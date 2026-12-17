import test from 'node:test'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { createAuvMiddleware } from './auvMiddleware.js'
import assert from 'node:assert/strict'
import { createAuvHandler } from '../supabase/functions/_shared/auv.js'
import { auvRequestBody, inboxIntent } from '../supabase/functions/_shared/auv-request.js'

const user = 'member-a'
const env = { SUPABASE_URL: 'https://db.example', SUPABASE_ANON_KEY: 'test-only', AUV_BASE_URL: 'https://model.example', AUV_API_KEY: 'test-only' }
const notice = { recipient_id: user, type: 'hall-reply', title: '大厅新回复', read_at: null, created_at: '2026-11-10T00:00:00Z' }
const context = () => ({ capturedAt: new Date().toISOString(), favoriteIds: ['library'], currentLocationId: 'library', locationSource: 'user_selected',
  timetable: { courses: [{ id: 'demo', name: '合成课程', weekday: 3, startTime: '08:00', endTime: '09:40', weeks: [7] }] } })
async function ask(text, { rows = {}, extra = {}, range, networkError, answer = '收到。' } = {}) {
  const queries = []
  const prompts = []
  const handler = createAuvHandler(env, async (url, options) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: user })
    if (url.startsWith(env.AUV_BASE_URL)) {
      prompts.push(JSON.parse(JSON.parse(options.body).messages[1].content))
      return Response.json({ choices: [{ message: { content: answer } }] })
    }
    const parsed = new URL(url)
    const table = parsed.pathname.split('/').at(-1)
    queries.push({ table, params: parsed.searchParams, headers: options.headers })
    if (networkError === table) return new Response('not public', { status: 403 })
    return Response.json(rows[table] ?? [], { headers: range ? { 'Content-Range': range } : {} })
  })
  const response = await handler(new Request('https://edge.example', { method: 'POST', headers: { Authorization: 'Bearer fake' },
    body: JSON.stringify({ mode: 'chat', text, userId: 'member-b', ...extra }) }))
  return { result: await response.json(), status: response.status, queries, prompts }
}

for (const [question, unread, replies] of [
  ['我最新的通知有哪些？', false, false], ['我有哪些新消息？', true, false],
  ['有人回复我了吗？', false, true], ['我有新回复吗？', true, true],
]) test('direct inbox — ' + question, async () => {
  const row = { ...notice, read_at: unread ? null : '2026-11-11T01:00:00Z' }
  const { result, queries, prompts } = await ask(question, { rows: { notifications: [row, { ...row, title: '另一个人', recipient_id: 'member-b' }] } })
  assert.equal(result.generated_by, 'notification_rule')
  assert.match(result.text, /大厅新回复/)
  assert.doesNotMatch(result.text, /另一个人/)
  assert.equal(prompts.length, 0)
  assert.equal(queries.length, 1)
  assert.equal(queries[0].headers.authorization, 'Bearer fake')
  for (const [key, value] of [['recipient_id', 'eq.member-a'], ['read_at', unread ? 'is.null' : null], ['type', replies ? 'eq.hall-reply' : null]]) {
    assert.equal(queries[0].params.get(key), value)
  }
})

test('inbox totals come from exact counts, never from page size', async () => {
  for (const [range, expected] of [['0-6/24', /24条未读/], ['0-6/*', /无法确认/], ['0-6/2', /无法确认/], [undefined, /无法确认/]]) {
    const { result, queries, prompts } = await ask('我有多少条未读回复？', { rows: { notifications: Array(7).fill(notice) }, range })
    assert.match(result.text, expected)
    assert.equal(queries[0].headers.Prefer, 'count=exact')
    assert.equal(queries[0].params.get('type'), 'eq.hall-reply')
    assert.equal(prompts.length, 0)
  }
  const empty = await ask('我有多少条未读通知？', { range: '*/0' })
  assert.match(empty.result.text, /0条未读/)
})

test('subscription updates separate regional messages, public events and personal replies', async () => {
  const eventId = '11111111-1111-4111-8111-111111111111'
  const rows = { notifications: [
    { ...notice, title: '区域新消息', type: 'hall-message' }, notice,
    { ...notice, title: '其他账号', recipient_id: 'member-b', type: 'hall-message' },
    { ...notice, title: '全校通告', type: 'campus-event', related_id: eventId, dedupe_key: 'information-event:' + eventId + ':1' },
    { ...notice, title: '已读消息', type: 'hall-message', read_at: '2026-12-01' },
  ], campus_events: [{ id: eventId, information_scope: 'all', information_revision: 1 }] }
  const { result, prompts } = await ask('我订阅的消息有更新吗？', { rows })
  assert.equal(prompts.length, 0)
  assert.match(result.text, /区域新消息/)
  assert.doesNotMatch(result.text, /其他账号|全校通告|大厅新回复|已读消息/)
  const failure = await ask('我订阅的消息有更新吗？', { rows, networkError: 'campus_events' })
  assert.match(failure.result.text, /部分|不完整/)
  assert.match(failure.result.text, /区域新消息/)
  assert.doesNotMatch(failure.result.text, /全校通告/)
  rows.campus_events[0].information_scope = 'subscribers'
  rows.notifications[3].title = '本人订阅的事件'
  const fresh = await ask('我订阅的消息有更新吗？', { rows })
  assert.match(fresh.result.text, /本人订阅的事件/)
  rows.campus_events[0].information_revision = 2
  const stale = await ask('我订阅的消息有更新吗？', { rows })
  assert.doesNotMatch(stale.result.text, /本人订阅的事件/)
  assert.match(stale.result.text, /部分|不完整/)
  const unknown = await ask('我订阅的消息有更新吗？', { rows: { notifications: [rows.notifications[3]] } })
  assert.match(unknown.result.text, /无法确认/)
  assert.doesNotMatch(unknown.result.text, /没有查到|本人订阅的事件/)
})

test('fallback does not report empty on failures, dates or compound questions', async () => {
  const { status, result } = await ask('我有新回复吗？', { networkError: 'notifications' })
  assert.equal(status, 502)
  assert.equal(result.error.code, 'context_unavailable')
  for (const text of ['我有新回复吗？还有今晚的活动呢？', '我今天有哪些未读通知？', '我回复了什么消息？']) {
    assert.equal(inboxIntent(text), null)
  }
})

test('unrelated venue questions only read public location and event sources', async () => {
  const { queries, result, prompts } = await ask('图书馆现在开不开？', { extra: { context: context() } })
  assert.equal(result.generated_by, 'knowledge_rule')
  assert.equal(prompts.length, 0)
  assert.deepEqual(queries.map(q => q.table).sort(), ['campus_events', 'campus_events', 'campus_locations', 'campus_services'])
  assert.equal(result.context_status.client_context_status, 'not_provided')
})

test('old APK context alias works, canonical stale input cannot fall back to another snapshot', async () => {
  const extra = { context: context() }
  const valid = await ask('我第7教学周的课表', { extra })
  assert.equal(valid.prompts[0].personal_context.timetable.courses[0].name, '合成课程')
  assert.equal(valid.queries.some(q => q.table === 'campus_timetables'), false)
  const stale = await ask('我第7教学周的课表', { extra: { ...extra, clientContext: { ...context(), capturedAt: '2000-01-01T00:00:00Z' } },
    rows: { campus_timetables: [{ user_id: 'member-b', timetable: context().timetable }] } })
  assert.equal(stale.result.context_status.client_context_status, 'stale_or_invalid')
  assert.equal(stale.result.context_status.sources.timetable.read_ok, false)
  assert.doesNotMatch(JSON.stringify(stale.prompts), /合成课程/)
})

test('only explicit follow-ups reuse relevant history and contacts are redacted on both paths', async () => {
  const extra = { context: context(), history: [{ role: 'user', content: '看一下我的课表 13900001111' }] }
  for (const text of ['那图书馆怎么走？', '请问我的课表怎么导入？']) {
    const request = auvRequestBody({ mode: 'chat', text, ...extra })
    assert.doesNotMatch(JSON.stringify(request), /13900001111|合成课程/)
    const { prompts, queries } = await ask(text, { extra })
    assert.doesNotMatch(JSON.stringify(prompts), /13900001111|合成课程/)
    assert.ok(!queries.some(q => q.table === 'campus_timetables'))
  }
  const follow = auvRequestBody({ mode: 'chat', text: '那明天呢？', ...extra })
  assert.ok(follow.clientContext.timetable)
  assert.doesNotMatch(JSON.stringify(follow), /13900001111/)
  const { prompts } = await ask('那明天呢？', { extra })
  assert.match(JSON.stringify(prompts), /我的课表/)
  assert.doesNotMatch(JSON.stringify(prompts), /13900001111/)
})

test('hand-selected place and favorites are reference facts, never live status', async () => {
  for (const text of ['我在哪？', '我收藏了哪些地点？']) {
    const { result, prompts } = await ask(text, { extra: { clientContext: context() } })
    assert.match(result.text, /图书馆/)
    assert.doesNotMatch(result.text, /正在营业|现在开放/)
    assert.equal(prompts.length, 0)
  }
})

for (const text of [
  '消息推送怎么设置？', '帮我写一条社团招新消息。', '帮我写一条给同学的聊天消息。', '麻烦介绍一下大学有哪些课程？',
  '帮我写一篇报修反馈。', '我怎么打开我的消息提醒？', '我想了解如何收藏路线。', '今年学校有什么最新消息？',
]) test('general questions do not load account records — ' + text, async () => {
  const extra = { context: context() }
  assert.equal(auvRequestBody({ mode: 'chat', text, ...extra }).clientContext, undefined)
  const { queries, prompts } = await ask(text, { extra, rows: { notifications: [{ ...notice, title: '合成的私人消息' }] } })
  assert.ok(!queries.some(q => ['campus_user_preferences', 'campus_timetables', 'campus_reports', 'notifications', 'hall_messages'].includes(q.table)))
  assert.doesNotMatch(JSON.stringify(prompts), /合成课程|合成的私人消息/)
})

const busyLibrary = { campus_locations: [{ id: 'library', name: '图书馆', open_status: 'open', crowd_status: 'busy' }] }
for (const [claim, allow] of [
  ['目前数据库登记图书馆人流较少。', false], ['目前数据库登记图书馆不排队。', false],
  ['现在图书馆人很多。', false], ['现在图书馆很拥挤。', false], ['目前数据库登记图书馆人流正常。', false],
  ['目前数据库登记图书馆已经关门。', false], ['目前数据库登记图书馆不拥挤。', false],
  ['目前数据库登记图书馆人流较多。', true], ['目前数据库登记图书馆开放。', true],
]) test('opening and crowd facts must match independently — ' + claim, async () => {
  const { result } = await ask('图书馆适合自习吗？', { rows: busyLibrary, answer: claim })
  assert.equal(result.generated_by, allow ? 'auv' : 'grounding_rule')
})

test('a registered crowd level provides no live queue estimate', async () => {
  const { result, prompts } = await ask('图书馆现在要排队吗？', { rows: busyLibrary, answer: '不必排队。' })
  assert.equal(prompts.length, 0)
  assert.match(result.text, /拥挤/)
  assert.match(result.text, /无法确认.{0,12}排队/)
})

test('dev gateway forwards requests above the old 16 KB cap and rejects bodies above 64,000 bytes', async () => {
  const handle = createAuvMiddleware(env)
  for (const [bytes, status] of [[64000, 401], [64001, 413]]) {
    // No authorization. The first body reaches the handler, the second is stopped before auth.
    const req = Object.assign(Readable.from([Buffer.alloc(20000), Buffer.alloc(bytes - 20000)]),
      { method: 'POST', url: '/api/auv-assistant', headers: {} })
    const res = Object.assign(new EventEmitter(), {
      writeHead(code) { this.status = code },
      end(body) { this.body = JSON.parse(body) },
    })
    await handle(req, res)
    assert.equal(res.status, status)
    if (status === 401) assert.equal(res.body.error.code, 'login_required')
  }
})
