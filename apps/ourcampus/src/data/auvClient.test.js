import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ getSession: vi.fn(), refreshSession: vi.fn() }))
vi.mock('./supabaseClient.js', () => ({ requireSupabase: () => ({ auth: { getSession: mocks.getSession, refreshSession: mocks.refreshSession } }), normalizeSupabaseUrl: (value) => value }))
import { requestAuv } from './auvClient.js'
import { buildAuvContext } from './auvContext.js'
import { createAuvHandler as snapshot } from '../../supabase/deployed/2026-11-10/backend/_shared/auv.js'
import { createAuvHandler as candidate } from '../../supabase/functions/_shared/auv.js'
let fetcher
beforeEach(() => {
  mocks.getSession.mockReset().mockResolvedValue({ data: { session: { access_token: 'test-user-token', user: { id: 'member-a' } } } })
  mocks.refreshSession.mockReset().mockRejectedValue(new Error('Unexpected refresh'))
  fetcher = vi.fn(async () => Response.json({ text: '测试回答' }))
  vi.stubGlobal('fetch', fetcher)
})
afterEach(() => vi.unstubAllGlobals())
describe('AUV client context contract', () => {
  it('sends structured context using the deployed field and never sends the legacy favorites field', async () => {
    const context = { capturedAt: '2026-11-10T08:00:00.000Z', locationSource: 'unknown', favoriteIds: ['library'] }
    await requestAuv({ text: '我收藏了什么', mode: 'chat', locationId: 'library', history: [], context, favoriteLocationIds: ['old-id'], expectedUserId: 'member-a' })
    const body = JSON.parse(fetcher.mock.calls[0][1].body)
    expect(body.clientContext).toEqual(context)
    expect(body).not.toHaveProperty('context')
    expect(body.locationId).toBe('library')
    expect(body).not.toHaveProperty('favoriteLocationIds')
    expect(body).not.toHaveProperty('expectedUserId')
  })
  it('does not send an old account context with a newly switched account token', async () => {
    mocks.getSession.mockResolvedValue({ data: { session: { access_token: 'other-test-token', user: { id: 'member-b' } } } })
    await expect(requestAuv({ text: '我的课表', mode: 'chat', expectedUserId: 'member-a', context: { capturedAt: '2026-11-10T08:00:00.000Z' } })).rejects.toThrow(/账号.*变化|重新/)
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('discards a successful response when the account changes during the request', async () => {
    fetcher.mockImplementationOnce(async () => {
      mocks.getSession.mockResolvedValue(session('member-b'))
      return Response.json({ text: '原账号通知' })
    })
    await expect(requestAuv({ text: '我有哪些新消息？', mode: 'chat', expectedUserId: 'member-a' })).rejects.toThrow(/账号已变化/)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(mocks.refreshSession).not.toHaveBeenCalled()
  })
  it('retains requests without an optional context and rejects signed-out sessions', async () => {
    await requestAuv({ text: '你好', mode: 'chat' })
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).not.toHaveProperty('clientContext')
    mocks.getSession.mockResolvedValue({ data: { session: null } })
    await expect(requestAuv({ text: '你好', mode: 'chat', expectedUserId: 'member-a' })).rejects.toThrow(/登录/)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

const session = (id = 'member-a', token = 'test-user-token') => ({ data: { session: { access_token: token, user: { id } } }, error: null })
const unauthorized = () => Response.json({ error: { message: '登录已失效，请重新登录。' } }, { status: 401 })
function refreshToSameAccount() {
  mocks.refreshSession.mockImplementation(async () => {
    const next = session('member-a', 'refreshed-test-token')
    mocks.getSession.mockResolvedValue(next)
    return next
  })
}
describe('single 401 recovery', () => {
  it('refreshes only after 401 and resends the identical question/context once with the same actor', async () => {
    fetcher.mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(Response.json({ text: '已恢复' }))
    refreshToSameAccount()
    const result = await requestAuv({ text: '我的下一节课', mode: 'chat', expectedUserId: 'member-a', context: { capturedAt: '2026-11-10T08:00:00.000Z', locationSource: 'unknown' } })
    expect(result.text).toBe('已恢复')
    expect(mocks.refreshSession).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body)
    expect(fetcher.mock.calls[1][1].headers.Authorization).toBe('Bearer refreshed-test-token')
  })
  it('does not retry a second 401 or refresh indefinitely', async () => {
    fetcher.mockImplementation(async () => unauthorized())
    refreshToSameAccount()
    await expect(requestAuv({ text: '我的下一节课', mode: 'chat', expectedUserId: 'member-a' })).rejects.toThrow(/登录/)
    expect(mocks.refreshSession).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it.each([502, 503])('does not refresh or retry a %s provider/gateway error', async (status) => {
    fetcher.mockResolvedValue(Response.json({ error: { message: '服务暂不可用' } }, { status }))
    await expect(requestAuv({ text: '图书馆', mode: 'chat', expectedUserId: 'member-a' })).rejects.toThrow(/不可用/)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(mocks.refreshSession).not.toHaveBeenCalled()
  })
  it('does not retry a network error that might have followed model processing', async () => {
    fetcher.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(requestAuv({ text: '图书馆', mode: 'chat', expectedUserId: 'member-a' })).rejects.toThrow(/连不上/)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(mocks.refreshSession).not.toHaveBeenCalled()
  })
  it('rejects a switched or signed-out actor before trying to refresh', async () => {
    mocks.getSession.mockResolvedValueOnce(session()).mockResolvedValueOnce(session('member-b'))
    fetcher.mockResolvedValue(unauthorized())
    await expect(requestAuv({ text: '我的课表', mode: 'chat', expectedUserId: 'member-a' })).rejects.toThrow(/账号.*变化|重新/)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(mocks.refreshSession).not.toHaveBeenCalled()
  })
  it.each([session('member-b'), { data: { session: null }, error: null }])('does not resend after refresh returns a different or missing actor', async (refreshed) => {
    mocks.refreshSession.mockResolvedValue(refreshed)
    fetcher.mockResolvedValue(unauthorized())
    await expect(requestAuv({ text: '我的课表', mode: 'chat', expectedUserId: 'member-a' })).rejects.toThrow(/账号.*变化|登录|重新/)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('checks the current session again after refresh before resending', async () => {
    mocks.getSession.mockResolvedValueOnce(session()).mockResolvedValueOnce(session()).mockResolvedValueOnce(session('member-b'))
    mocks.refreshSession.mockResolvedValue(session('member-a', 'refreshed-test-token'))
    fetcher.mockResolvedValue(unauthorized())
    await expect(requestAuv({ text: '我的课表', mode: 'chat', expectedUserId: 'member-a' })).rejects.toThrow(/账号.*变化|重新/)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('does not resend after the page is closed while refresh is pending', async () => {
    const controller = new AbortController()
    mocks.refreshSession.mockImplementation(async () => { controller.abort(); return session('member-a', 'refreshed-test-token') })
    fetcher.mockResolvedValue(unauthorized())
    await expect(requestAuv({ text: '我的课表', mode: 'chat', expectedUserId: 'member-a' }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

// Exercise the actual wire format through both handlers. Only HTTP dependencies are mocked.
describe.each([['v37', snapshot], ['candidate', candidate]])('%s AUV transport', (_, createHandler) => {
  it('delivers a real app snapshot for the requested week, without teachers, notes or coordinates', async () => {
    let modelInput
    const handle = createHandler({
      SUPABASE_URL: 'https://auth.example', SUPABASE_ANON_KEY: 'test-only',
      AUV_BASE_URL: 'https://model.example/v1', AUV_API_KEY: 'test-only', AUV_PERSONA_MODEL: 'test-chat',
    }, async (url, options) => {
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: 'member-a' })
      if (url.includes('/rest/v1/')) return Response.json([])
      modelInput = JSON.parse(options.body)
      return Response.json({ choices: [{ message: { content: '这周有电子技术。' } }] })
    })
    fetcher.mockImplementation((_, init) => handle(new Request('https://edge.example', init)))
    const context = buildAuvContext({
      locations: [{ id: 'library' }, { id: 'east-gate' }], manualLocationId: 'library',
      favoriteIds: ['library'], routePlan: { originId: 'east-gate', destinationId: 'library', mode: 'shortest' },
      timetable: { version: 1, semester: '2026-2027-1', termStart: '2026-08-31', dateConfirmed: true,
        courses: [{ id: 'c', name: '电子技术', classroom: '201', teacher: '保密教师', weekday: 3, weeks: [11], periods: [1, 2], startTime: '08:00', endTime: '09:40' }],
        unscheduled: [{ name: '实验', note: '内部备注' }] },
    })
    const reply = await requestAuv({ text: '请按第11教学周课表、当前位置、路线和收藏规划这周', context, mode: 'chat', expectedUserId: 'member-a' })
    expect(reply.context_status).toMatchObject({ client_context_status: 'client_provided', timetable_source: 'client_provided' })
    expect(modelInput.model).toBe('test-chat')
    const content = modelInput.messages[1].content
    expect(JSON.parse(content).personal_context).toMatchObject({ currentLocationId: 'library', favoriteIds: ['library'],
      route: { destinationId: 'library' }, timetable: { requested_week: 11, courses: [{ name: '电子技术' }] } })
    expect(content).not.toMatch(/保密教师|内部备注|latitude|longitude/)
  })
})

it.each([['extract', '图书馆施工'], ['chat', '你好！'], ['chat', '我有哪些新消息？'], ['chat', '有人回复我了吗？']])(
  'sends no private snapshot or history for %s %s', async (mode, text) => {
    await requestAuv({ mode, text, context: { timetable: { courses: [] } }, history: [{ role: 'user', content: '上个问题' }] })
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ mode, text, locationId: null })
  })

it('keeps a place question separate from unrelated personal data', async () => {
  const context = { capturedAt: new Date().toISOString(), timetable: {}, favoriteIds: ['library'], position: {}, route: {}, userId: 'bad' }
  await requestAuv({ mode: 'chat', text: '图书馆开不开？', context })
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).not.toHaveProperty('clientContext')
})
