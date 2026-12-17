import test from 'node:test'
import assert from 'node:assert/strict'
import { createInformationWorker } from '../supabase/functions/_shared/campus-information-worker.js'

const noticeId = '11111111-1111-4111-8111-111111111111'
const messageId = '22222222-2222-4222-8222-222222222222'
const notification = { id: noticeId, recipient_id: 'recipient-a', type: 'hall-message', related_type: 'message', related_id: messageId, dedupe_key: `hall-message:${messageId}`, read_at: null, title: '社区新消息', body: '不应直接放进系统通知的聊天正文', context: {} }
const defaultDevice = {
  id: 'device-a', cid: 'cid-a', installation_id: 'install-a', user_id: notification.recipient_id,
  provider: 'getui', enabled: true, updated_at: new Date().toISOString(),
}
function fixture({
  contexts = [{ deliverable: true, region_id: 'living', message_id: messageId }],
  notice = notification, rpcError = false, event = null, reports = [], subscriptions = [],
  rejectFirstPush = false, devices = [defaultDevice], accepted = [],
  // State transitions on the first send check, and again after token expiry.
  beforeSend = [], providerResults = [], finishResult = true, receiptWriteFails = false,
  otherJobs = [],
} = {}) {
  const calls = []
  let noticeIndex = 0
  let deviceIndex = 0
  let contextIndex = 0
  let sendCount = 0
  const env = { SUPABASE_URL: 'https://campus.example', SUPABASE_SERVICE_ROLE_KEY: 'service-test-only', CAMPUS_WORKER_TOKEN: 'test-worker-token-at-least-32-characters', GETUI_APP_ID: 'push-test-app', GETUI_APP_KEY: 'push-test-key', GETUI_MASTER_SECRET: 'push-test-secret' }
  const fetcher = async (url, options = {}) => {
    calls.push({ url, options })
    if (url.endsWith('/rpc/campus_claim_information_jobs')) return Response.json([...otherJobs, { id: 'push-job', kind: 'push', target_id: noticeId, claim_token: 'test-lease' }])
    if (url.endsWith('/rpc/campus_finish_information_job')) return Response.json(finishResult)
    if (url.includes('/notifications?id=')) {
      const state = beforeSend[noticeIndex++ - 1] ?? {}
      const row = Object.hasOwn(state, 'notice') ? state.notice : notice
      const receipts = (state.accepted ?? accepted).map(device_id => ({ device_id }))
      return Response.json(row ? [{ ...row, campus_push_receipts: receipts }] : [])
    }
    if (url.endsWith('/rpc/campus_hall_push_context')) {
      assert.deepEqual(JSON.parse(options.body), { p_notification_id: noticeId })
      if (rpcError) return Response.json({ error: 'not available' }, { status: 503 })
      return Response.json(contexts[Math.min(contextIndex++, contexts.length - 1)])
    }
    if (url.includes('/campus_events?')) return Response.json(event ? [event] : [])
    if (url.includes('/campus_reports?')) return Response.json(reports)
    if (url.includes('/campus_subscriptions?')) return Response.json(subscriptions)
    if (url.includes('/campus_push_devices?')) {
      assert.ok(url.includes('user_id=eq.recipient-a'))
      assert.ok(url.includes('enabled=eq.true'))
      const current = beforeSend[deviceIndex++ - 1]?.devices ?? devices
      const id = new URL(url).searchParams.get('id')
      return Response.json(current.map(d => ({ ...defaultDevice, ...d })).filter(d => !id || id === 'eq.' + d.id))
    }
    if (url.includes('/campus_push_receipts?')) {
      assert.equal(options.method, 'POST')
      return Response.json(null, { status: receiptWriteFails ? 503 : 200 })
    }
    if (url.endsWith('/auth')) return Response.json({ code: 0, data: { token: 'provider-test-token', expire_time: Date.now() + 3600000 } })
    if (url.endsWith('/push/single/cid')) {
      const i = sendCount++
      if (rejectFirstPush && i === 0) return Response.json({ code: 10001 })
      return Response.json(providerResults[i] ?? { code: 0, data: { task: { [JSON.parse(options.body).audience.cid[0]]: 'successed_online' } } })
    }
    return Response.json(null)
  }
  const run = () => createInformationWorker(env, fetcher)(new Request('https://worker.example', { method: 'POST', headers: { 'x-campus-worker-token': env.CAMPUS_WORKER_TOKEN } }))
  return { calls, run, providerCalls: () => calls.filter(({ url }) => url.startsWith('https://restapi.getui.com/')), sends: () => calls.filter(({ url }) => url.endsWith('/push/single/cid')) }
}

for (const reason of ['unsubscribed', 'message-deleted', 'self-authored']) {
  test(`hall push does not contact the provider when database authorization denies ${reason}`, async () => {
    const mock = fixture({ contexts: [{ deliverable: false }] })
    const reply = await mock.run()
    assert.equal(reply.status, 200)
    assert.deepEqual((await reply.json()).results, ['skipped'])
    assert.ok(mock.calls.some(({ url }) => url.endsWith('/rpc/campus_hall_push_context')))
    assert.equal(mock.providerCalls().length, 0)
    assert.ok(!mock.calls.some(({ url }) => url.includes('/campus_push_devices?')))
  })
}

test('hall push fails closed when its authorization RPC is unavailable', async () => {
  const mock = fixture({ rpcError: true })
  const reply = await mock.run()
  assert.deepEqual((await reply.json()).results, ['processing_failed'])
  assert.equal(mock.providerCalls().length, 0)
})

test('hall push rechecks subscription and message validity immediately before delivery', async () => {
  const mock = fixture({ contexts: [{ deliverable: true, region_id: 'living', message_id: messageId }, { deliverable: false }] })
  await mock.run()
  assert.ok(mock.calls.filter(({ url }) => url.endsWith('/rpc/campus_hall_push_context')).length >= 2)
  assert.equal(mock.sends().length, 0)
  assert.ok(!mock.calls.some(({ url, options }) => url.includes('/campus_push_receipts?') && options.method === 'POST'))
})

test('valid hall push targets only the recipient devices and keeps message text out of system notifications', async () => {
  const mock = fixture({ devices: [{ id: 'device-a', cid: 'cid-a' }, { id: 'device-b', cid: 'cid-b' }] })
  const reply = await mock.run()
  assert.deepEqual((await reply.json()).results, ['processed'])
  assert.deepEqual(mock.sends().map(({ options }) => JSON.parse(options.body).audience.cid), [['cid-a'], ['cid-b']])
  for (const { options } of mock.sends()) {
    assert.ok(!options.body.includes(notification.body))
    assert.ok(JSON.parse(options.body).push_message.notification.intent.includes(`S.campusNoticeId=${noticeId}`))
  }
  const receipts = mock.calls.filter(({ url, options }) => url.includes('/campus_push_receipts?') && options.method === 'POST').map(({ options }) => JSON.parse(options.body))
  assert.deepEqual(receipts.map(({ notification_id, device_id }) => [notification_id, device_id]), [[noticeId, 'device-a'], [noticeId, 'device-b']])
})

test('already-read hall notifications never request authorization or contact the provider', async () => {
  const mock = fixture({ notice: { ...notification, read_at: new Date().toISOString() } })
  await mock.run()
  assert.equal(mock.providerCalls().length, 0)
  assert.ok(!mock.calls.some(({ url }) => url.endsWith('/rpc/campus_hall_push_context')))
})

const eventId = '33333333-3333-4333-8333-333333333333'
const otherReportId = '44444444-4444-4444-8444-444444444444'
const eventNotice = { ...notification, type: 'campus-event', related_type: 'event', related_id: eventId, dedupe_key: `information-event:${eventId}:2` }
const activeEvent = { status: 'active', end_at: new Date(Date.now() + 3600000).toISOString(), information_revision: 2, information_scope: 'all', location_id: 'library', information_kind: 'construction' }
for (const [reason, event, notice] of [
  ['missing', null, eventNotice],
  ['inactive', { ...activeEvent, status: 'draft' }, eventNotice],
  ['expired', { ...activeEvent, end_at: '2020-01-01T00:00:00Z' }, eventNotice],
  ['stale-revision', activeEvent, { ...eventNotice, dedupe_key: `information-event:${eventId}:1` }],
  ['unsubscribed', { ...activeEvent, information_scope: 'subscribers' }, eventNotice],
]) {
  test(`existing event delivery guard still denies ${reason} notifications`, async () => {
    const mock = fixture({ notice, event })
    const reply = await mock.run()
    assert.deepEqual((await reply.json()).results, ['skipped'])
    assert.equal(mock.providerCalls().length, 0)
  })
}

for (const [reason, override] of [
  ['unknown scope', { information_scope: null }],
  ['invalid revision', { information_revision: 0 }],
  ['non-integer revision', { information_revision: '2' }],
]) {
  test('even a matching subscription cannot override ' + reason, async () => {
    const event = { ...activeEvent, ...override }
    const notice = { ...eventNotice, dedupe_key: 'information-event:' + eventId + ':' + event.information_revision }
    const mock = fixture({ notice, event, subscriptions: [{ location_id: 'library', kind: '' }] })
    assert.deepEqual((await (await mock.run()).json()).results, ['skipped'])
    assert.equal(mock.providerCalls().length, 0)
  })
}

test('a valid subscription and matching revision allow a scoped notification', async () => {
  const event = { ...activeEvent, information_scope: 'subscribers' }
  const mock = fixture({ notice: eventNotice, event, subscriptions: [{ location_id: 'library', kind: '' }] })
  assert.deepEqual((await (await mock.run()).json()).results, ['processed'])
  assert.equal(mock.sends().length, 1)
})

test('valid public event notification retains its recipient filter and remaining-time TTL', async () => {
  const mock = fixture({ notice: eventNotice, event: activeEvent })
  const reply = await mock.run()
  assert.deepEqual((await reply.json()).results, ['processed'])
  assert.equal(mock.sends().length, 1)
  const ttl = JSON.parse(mock.sends()[0].options.body).settings.ttl
  assert.ok(ttl >= 1000 && ttl <= 3600000)
  assert.ok(mock.calls.filter(({ url }) => url.includes('/campus_events?')).length >= 2)
})

test('existing lost-match guard denies a pair if either original report is no longer active', async () => {
  const notice = { ...notification, type: 'lost-match', related_type: 'lost-found', related_id: messageId, dedupe_key: `lost-match:${messageId}:${otherReportId}` }
  const mock = fixture({ notice, reports: [{ id: messageId, status: 'analyzed' }, { id: otherReportId, status: 'resolved' }] })
  const reply = await mock.run()
  assert.deepEqual((await reply.json()).results, ['skipped'])
  assert.equal(mock.providerCalls().length, 0)
})

test('existing lost-subscription guard denies notifications after the recipient unsubscribes', async () => {
  const notice = { ...notification, type: 'lost-subscription', related_type: 'lost-found', related_id: messageId, dedupe_key: `lost-subscription:${messageId}` }
  const mock = fixture({ notice, reports: [{ id: messageId, status: 'submitted', kind: 'found', location_id: 'library' }] })
  const reply = await mock.run()
  assert.deepEqual((await reply.json()).results, ['skipped'])
  assert.equal(mock.providerCalls().length, 0)
})

test('hall authorization is checked again after provider authentication expires before retry', async () => {
  const allowed = { deliverable: true, region_id: 'living', message_id: messageId }
  const mock = fixture({ contexts: [allowed, allowed, { deliverable: false }], rejectFirstPush: true })
  const reply = await mock.run()
  assert.deepEqual((await reply.json()).results, ['skipped'])
  assert.equal(mock.sends().length, 1)
  assert.equal(mock.calls.filter(({ url }) => url.endsWith('/auth')).length, 2)
  assert.ok(!mock.calls.some(({ url, options }) => url.includes('/campus_push_receipts?') && options.method === 'POST'))
})

const outcome = (status, providerAccepted = 0, alreadyAccepted = 0, invalidatedDevices = 0) =>
  ({ status, providerAccepted, alreadyAccepted, invalidatedDevices })

for (const [status, config, previous] of [
  ['no_device', { devices: [] }, 0],
  ['already_accepted', { accepted: [defaultDevice.id] }, 1],
  ['ineligible', { notice: null }, 0],
  ['ineligible', { notice: { ...notification, context: { delivery: 'in-app' } } }, 0],
]) {
  const label = config.notice?.context?.delivery ?? status
  test('worker distinguishes ' + label + ' without authenticating to Getui', async () => {
    const mock = fixture(config)
    const result = await (await mock.run()).json()
    assert.deepEqual(result, { processed: 1, results: ['skipped'], pushOutcomes: [outcome(status, 0, previous)] })
    assert.equal(mock.providerCalls().length, 0)
    const finish = mock.calls.find(({ url }) => url.endsWith('/rpc/campus_finish_information_job'))
    assert.equal(JSON.parse(finish.options.body).p_error, undefined)
  })
}

for (const [reason, fields] of [
  ['account reassignment', { user_id: 'recipient-b' }],
  ['rotated CID', { cid: 'cid-replaced' }],
  ['new installation', { installation_id: 'another-installation' }],
  ['disabled', { enabled: false }],
  ['expired', { updated_at: '2020-01-01T00:00:00Z' }],
  ['malformed last update', { updated_at: null }],
  ['provider mismatch', { provider: 'other' }],
]) {
  test('the final device check blocks ' + reason, async () => {
    const mock = fixture({ beforeSend: [{ devices: [fields] }] })
    const result = await (await mock.run()).json()
    assert.deepEqual(result.pushOutcomes, [outcome('ineligible', 0, 0, 1)])
    assert.equal(mock.sends().length, 0)
    assert.ok(!mock.calls.some(({ url }) => url.includes(defaultDevice.cid)))
  })
}

for (const [reason, notice] of [
  ['read', { ...notification, read_at: new Date().toISOString() }],
  ['withdrawn', null],
  ['retargeted', { ...notification, recipient_id: 'recipient-b' }],
  ['moved to inbox only', { ...notification, context: { delivery: 'in-app' } }],
  ['revised', { ...notification, dedupe_key: 'different' }],
]) {
  test('the final notification check blocks a notice that was ' + reason, async () => {
    const mock = fixture({ beforeSend: [{ notice }] })
    const result = await (await mock.run()).json()
    assert.deepEqual(result.results, ['skipped'])
    assert.equal(result.pushOutcomes[0].status, 'ineligible')
    assert.equal(mock.sends().length, 0)
  })
}

for (const [reason, change, expected] of [
  ['changed binding', { devices: [{ user_id: 'recipient-b' }] }, outcome('ineligible', 0, 0, 1)],
  ['read notice', { notice: { ...notification, read_at: new Date().toISOString() } }, outcome('ineligible', 0, 0, 1)],
  ['existing receipt', { accepted: [defaultDevice.id] }, outcome('already_accepted', 0, 1)],
]) {
  test('token refresh revalidates ' + reason + ' before a second attempt', async () => {
    const mock = fixture({ rejectFirstPush: true, beforeSend: [{}, change] })
    const result = await (await mock.run()).json()
    assert.deepEqual(result.pushOutcomes, [expected])
    assert.equal(mock.sends().length, 1)
    assert.equal(mock.calls.filter(({ url }) => url.endsWith('/auth')).length, 2)
    assert.ok(!mock.calls.some(({ url, options }) => url.includes('/campus_push_receipts?') && options.method === 'POST'))
  })
}

test('a valid retry preserves the request ID and counts one provider acceptance only', async () => {
  const mock = fixture({ rejectFirstPush: true, providerResults: [null, { code: 0, data: { task: { [defaultDevice.cid]: 'successed_offline' } } }] })
  const result = await (await mock.run()).json()
  assert.deepEqual(result, { processed: 1, results: ['processed'], pushOutcomes: [outcome('accepted', 1)] })
  const [first, second] = mock.sends().map(({ options }) => JSON.parse(options.body))
  assert.equal(first.request_id, second.request_id)
  assert.ok(!JSON.stringify(result).includes(defaultDevice.cid))
  assert.ok(mock.calls.filter(({ url }) => url.includes('/notifications?id=')).every(({ url }) => url.includes('campus_push_receipts(device_id)')))
})

for (const [reason, data] of [
  ['another device', { task: { 'cid-b': 'successed_online' } }],
  ['another success alongside our failure', { task: { 'cid-b': 'successed_online', 'cid-a': 'failed' } }],
  ['conflicting tasks', { one: { 'cid-a': 'successed_online' }, two: { 'cid-a': 'failed' } }],
  ['inactive target', { task: { 'cid-a': 'successed_ignore' } }],
  ['missing result', null],
]) {
  test('single push rejects ' + reason + ' without a receipt', async () => {
    const mock = fixture({ providerResults: [{ code: 0, data }] })
    const result = await (await mock.run()).json()
    assert.deepEqual(result.results, ['push_not_accepted'])
    assert.deepEqual(result.pushOutcomes, [outcome('failed', 0)])
    assert.ok(!mock.calls.some(({ url }) => url.includes('/campus_push_receipts?')))
  })
}

test('batch skips accepted devices and continues past a revoked binding', async () => {
  const devices = [defaultDevice, { id: 'device-b', cid: 'cid-b' }, { id: 'device-c', cid: 'cid-c' }]
  const mock = fixture({ devices, accepted: [defaultDevice.id], beforeSend: [{ devices: [] }] })
  const result = await (await mock.run()).json()
  assert.deepEqual(result.pushOutcomes, [outcome('partial', 1, 1, 1)])
  assert.deepEqual(mock.sends().map(({ options }) => JSON.parse(options.body).audience.cid), [['cid-c']])
  assert.equal(mock.calls.filter(({ url }) => url.includes('/campus_push_devices?')).length, 3)
})

test('a later provider error preserves earlier acceptance without marking the whole job successful', async () => {
  const devices = [defaultDevice, { id: 'device-b', cid: 'cid-b' }]
  const mock = fixture({ devices, providerResults: [null, { code: 0, data: { task: { 'cid-b': 'failed' } } }] })
  const result = await (await mock.run()).json()
  assert.deepEqual(result.results, ['push_not_accepted'])
  assert.deepEqual(result.pushOutcomes, [outcome('failed', 1)])
  const finish = mock.calls.find(({ url }) => url.endsWith('/rpc/campus_finish_information_job'))
  assert.equal(JSON.parse(finish.options.body).p_error, 'push_not_accepted')
  assert.equal(mock.calls.filter(({ url, options }) => url.includes('/campus_push_receipts?') && options.method === 'POST').length, 1)
})

test('mixed batch reports claimed jobs separately from device acceptances and preserves order', async () => {
  const mock = fixture({
    otherJobs: [{ id: 'analysis-job', kind: 'analysis', target_id: 'retired', claim_token: 'other-lease' }],
    devices: [defaultDevice, { id: 'device-b', cid: 'cid-b', installation_id: 'install-b' }],
  })
  const result = await (await mock.run()).json()
  assert.deepEqual(result, { processed: 2, results: ['skipped', 'processed'], pushOutcomes: [null, outcome('accepted', 2)] })
  assert.equal(mock.sends().length, 2)
})

test('receipt write failure keeps the provider count and marks the job for retry', async () => {
  const mock = fixture({ receiptWriteFails: true })
  const result = await (await mock.run()).json()
  assert.deepEqual(result, { processed: 1, results: ['processing_failed'], pushOutcomes: [outcome('failed', 1)] })
  const finish = mock.calls.find(({ url }) => url.endsWith('/rpc/campus_finish_information_job'))
  assert.equal(JSON.parse(finish.options.body).p_error, 'processing_failed')
})

test('lost lease during settlement does not erase an earlier provider acceptance', async () => {
  const mock = fixture({ finishResult: false })
  const result = await (await mock.run()).json()
  assert.deepEqual(result, { processed: 1, results: ['cancelled'], pushOutcomes: [outcome('accepted', 1)] })
})

test('a nearly expired event is never assigned a TTL beyond the event deadline', async () => {
  const mock = fixture({ notice: eventNotice, event: { ...activeEvent, end_at: new Date(Date.now() + 900).toISOString() } })
  const result = await (await mock.run()).json()
  assert.equal(mock.sends().length, 0)
  assert.equal(result.pushOutcomes[0].status, 'ineligible')
})
