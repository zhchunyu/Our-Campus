import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: {},
  notices: vi.fn(), count: vi.fn(), update: vi.fn(), reports: vi.fn(), subscriptions: vi.fn(), events: vi.fn(),
}))
vi.mock('react', () => import('./testHookHarness.js'))
import { cleanup, deferred, renderHook } from './testHookHarness.js'
vi.mock('../../data/supabaseClient.js', () => ({
  supabase: {
    channel: () => ({
      on(_event, { table }, handler) { mocks.handlers[table] = handler; return this },
      subscribe() { return this },
    }),
    removeChannel() {},
    from(table) {
      let execute = { notifications: mocks.notices, campus_reports: mocks.reports, campus_subscriptions: mocks.subscriptions }[table]
      return {
        select(_fields, options) { if (options?.head) execute = mocks.count; return this },
        update() { execute = mocks.update; return this },
        eq() { return this }, is() { return this }, order() { return this }, limit() { return this }, or() { return this },
        then(resolve, reject) { return execute().then(resolve, reject) },
      }
    },
  },
}))
vi.mock('../../data/campusInformation.js', () => ({ listActiveInformationEvents: mocks.events, informationError: e => e.message }))
import { useCampusInformation } from './useCampusInformation.js'

const rows = (...ids) => ({ data: ids.map(id => ({ id })) })
const settle = () => vi.advanceTimersByTimeAsync(0)
const render = (userId = 'a') => renderHook(useCampusInformation, userId)

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
  mocks.handlers = {}
  vi.resetAllMocks()
  mocks.notices.mockResolvedValue(rows('latest'))
  mocks.count.mockResolvedValue({ count: 1 })
  mocks.update.mockResolvedValue({ error: null })
  mocks.reports.mockResolvedValue(rows('report'))
  mocks.subscriptions.mockResolvedValue(rows())
  mocks.events.mockResolvedValue([])
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('campus inbox synchronization', () => {
  it('shows notifications while campus events are slow or unavailable', async () => {
    const events = deferred()
    mocks.events.mockReturnValueOnce(events.promise)
    render(); await settle()
    expect(render()).toMatchObject({ notices: [{ id: 'latest' }], unread: 1, inboxStatus: 'ready', status: 'loading' })
    events.reject(new Error('events offline')); await settle()
    expect(render()).toMatchObject({ inboxStatus: 'ready', status: 'error', error: 'events offline', inboxError: '' })
  })

  it('does not lose the list or disable publishing on a failed unread count', async () => {
    mocks.count.mockResolvedValueOnce({ error: new Error('count failed') })
    render(); await settle()
    expect(render()).toMatchObject({ notices: [{ id: 'latest' }], inboxStatus: 'ready', status: 'ready', inboxError: 'count failed' })
    await render().refresh()
    expect(render()).toMatchObject({ unread: 1, inboxError: '' })
  })

  it('coalesces changes during a slow read without losing the newest notice or fetching reports', async () => {
    const slow = deferred()
    mocks.notices.mockReturnValueOnce(slow.promise)
    render(); await settle()
    for (let i = 0; i < 3; i++) {
      mocks.handlers.notifications()
      await vi.advanceTimersByTimeAsync(250)
    }
    expect(mocks.notices).toHaveBeenCalledTimes(1)
    slow.resolve(rows('old')); await settle()
    expect(mocks.notices).toHaveBeenCalledTimes(2)
    expect(render().notices).toEqual([{ id: 'latest' }])
    expect(mocks.events).toHaveBeenCalledTimes(1)
    expect(mocks.reports).toHaveBeenCalledTimes(1)
  })

  it('awaits a fresh inbox read after a successful mark-read while a stale read is running', async () => {
    const slow = deferred()
    mocks.count.mockReturnValueOnce(slow.promise).mockResolvedValue({ count: 0 })
    render(); await settle()
    const finished = vi.fn()
    const write = render().markRead('latest').then(finished)
    await settle()
    expect(finished).not.toHaveBeenCalled()
    slow.resolve({ count: 1 })
    await write
    expect(render().unread).toBe(0)
    expect(mocks.count).toHaveBeenCalledTimes(2)
    expect(mocks.events).toHaveBeenCalledTimes(1)
  })

  it('refreshes within a bounded window under continuous events and leaves the inbox alone on campus changes', async () => {
    render(); await settle()
    for (let i = 0; i < 5; i++) {
      mocks.handlers.notifications()
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(mocks.notices).toHaveBeenCalledTimes(2)
    mocks.handlers.campus_events()
    mocks.handlers.campus_reports()
    await vi.advanceTimersByTimeAsync(250)
    expect(mocks.notices).toHaveBeenCalledTimes(2)
    expect(mocks.events).toHaveBeenCalledTimes(2)
  })

  it('rejects an older page that arrives after its cursor was replaced by a newer inbox', async () => {
    const previousPage = deferred()
    mocks.notices.mockResolvedValueOnce(rows(...Array.from({ length: 50 }, (_, i) => i)))
      .mockReturnValueOnce(previousPage.promise)
    render(); await settle()
    const paging = render().loadMore()
    await settle()
    await render().refresh()
    previousPage.resolve(rows('withdrawn'))
    await paging
    expect(render().notices).toEqual([{ id: 'latest' }])
  })

  it('discards an old response, queued refresh, and stale write callback across A → B → A', async () => {
    const slow = deferred()
    mocks.notices.mockReturnValueOnce(slow.promise)
    const firstLogin = render()
    await settle()
    firstLogin.refresh()
    render('b'); await settle()
    render('a'); await settle()
    await firstLogin.markRead('previous')
    slow.resolve(rows('previous')); await settle()
    expect(render().notices).toEqual([{ id: 'latest' }])
    expect(mocks.notices).toHaveBeenCalledTimes(3)
    expect(mocks.update).not.toHaveBeenCalled()
  })
})
