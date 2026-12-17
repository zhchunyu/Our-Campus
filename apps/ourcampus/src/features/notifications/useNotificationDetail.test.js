import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, deferred, renderHook } from './testHookHarness.js'
import { useNotificationDetail } from './useNotificationDetail.js'

const mock = vi.hoisted(() => ({
  lookup: vi.fn(), message: vi.fn(), revalidate: vi.fn(), read: vi.fn(), open: vi.fn(), error: vi.fn(),
}))
vi.mock('react', () => import('./testHookHarness.js'))
vi.mock('../../data/hallNotifications.js', () => ({
  getHallNotificationMessage: mock.message, getCurrentHallNotificationDetail: mock.revalidate,
}))
vi.mock('../../data/supabaseClient.js', () => ({
  requireSupabase: () => ({
    from(table) {
      const filters = {}
      return {
        select() { return this },
        eq(key, value) { filters[key] = value; return this },
        maybeSingle() { return mock.lookup(table, filters) },
      }
    },
  }),
}))

const first = { id: '11111111-1111-4111-8111-111111111111', recipient_id: 'a', related_type: 'message' }
const second = { ...first, id: '22222222-2222-4222-8222-222222222222' }
const info = { notices: [], markRead: mock.read }
const render = (noticeId, noticeOpenSeq = 0, userId = 'a') => renderHook(useNotificationDetail, {
  noticeId, noticeOpenSeq, userId, information: info, onOpen: mock.open, setError: mock.error,
})
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  mock.lookup.mockImplementation(async (_table, { id }) => ({ data: id === first.id ? first : second }))
  mock.message.mockImplementation(async notice => ({ id: notice.id }))
  mock.revalidate.mockImplementation(async notice => ({ notice, target: { id: notice.id } }))
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('notification detail ordering', () => {
  it('does not display or mark an older tap read after the next detail opens', async () => {
    const slow = deferred()
    mock.message.mockReturnValueOnce(slow.promise)
    render(first.id)
    await settle()
    expect(mock.lookup).toHaveBeenCalledWith('notifications', { id: first.id, recipient_id: 'a' })
    expect(mock.message).toHaveBeenCalledWith(first)
    render(second.id)
    await settle()
    slow.resolve({ id: first.id })
    await settle()
    expect(render(second.id).detail.notice).toEqual(second)
    expect(mock.read.mock.calls).toEqual([[second.id]])
    expect(mock.open).toHaveBeenCalledTimes(1)
  })

  it('opens the same ID on a new tap, without replaying it on ordinary renders', async () => {
    render(first.id, 1)
    await settle()
    render(first.id, 1).dismiss()
    expect(render(first.id, 1).detail).toBeNull()
    await settle()
    expect(mock.read).toHaveBeenCalledTimes(1)
    render(first.id, 2)
    await settle()
    expect(render(first.id, 2).detail.notice).toEqual(first)
    expect(mock.read.mock.calls).toEqual([[first.id], [first.id]])
  })

  it('lets an inbox selection supersede a pending push lookup and its error', async () => {
    const slow = deferred()
    mock.lookup.mockReturnValueOnce(slow.promise)
    const view = render(first.id)
    await view.showNotice(second)
    slow.reject(new Error('stale error'))
    await settle()
    expect(render(first.id).detail.notice).toEqual(second)
    expect(mock.error).not.toHaveBeenCalledWith('stale error')
    expect(mock.read.mock.calls).toEqual([[second.id]])
  })

  it.each(['dismiss', 'unmount', 'account change'])('discards pending loads after %s', async action => {
    const slow = deferred()
    mock.message.mockReturnValueOnce(slow.promise)
    const view = render(first.id)
    await settle()
    if (action === 'dismiss') view.dismiss()
    if (action === 'unmount') cleanup()
    if (action === 'account change') render(null, 0, 'b')
    slow.resolve({ id: first.id })
    await settle()
    expect(mock.open).not.toHaveBeenCalled()
    expect(mock.read).not.toHaveBeenCalled()
  })

  it('rejects another recipient even if a lookup returns a mismatched row', async () => {
    render(first.id, 1, 'b')
    await settle()
    expect(mock.error).toHaveBeenCalledWith(expect.stringContaining('不属于当前账号'))
    expect(mock.message).not.toHaveBeenCalled()
    expect(mock.read).not.toHaveBeenCalled()
  })

  it('does not let an old chat revalidation clear a newer opening of the same ID', async () => {
    const slow = deferred()
    mock.revalidate.mockReturnValueOnce(slow.promise)
    render(first.id, 1)
    await settle()
    render(first.id, 1)
    expect(mock.revalidate).toHaveBeenCalledTimes(1)
    render(first.id, 2)
    await settle()
    render(first.id, 2)
    slow.resolve(null)
    await settle()
    expect(render(first.id, 2).detail.notice).toEqual(first)
    expect(mock.error).not.toHaveBeenCalledWith(expect.stringContaining('已撤回'))
  })
})
