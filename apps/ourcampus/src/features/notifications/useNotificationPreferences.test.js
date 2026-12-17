import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, deferred, renderHook } from './testHookHarness.js'

vi.mock('react', () => import('./testHookHarness.js'))
const mocks = vi.hoisted(() => ({ session: vi.fn(), read: vi.fn(), write: vi.fn() }))
vi.mock('../../data/supabaseClient.js', () => ({
  supabase: {
    auth: { getSession: mocks.session },
    from(table) {
      return {
        select(fields) { this.fields = fields; return this },
        eq(column, id) { this.owner = { column, id }; return this },
        maybeSingle() { return this },
        setHeader(...headers) { return mocks.read(table, this.fields, this.owner, headers) },
      }
    },
    rpc(name, args) { return { setHeader: (...headers) => mocks.write(name, args, headers) } },
  },
}))
import { useNotificationPreferences } from './useNotificationPreferences.js'

const userA = '11111111-1111-4111-8111-111111111111'
const userB = '22222222-2222-4222-8222-222222222222'
const render = (id = userA) => renderHook(useNotificationPreferences, id)
const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const session = id => ({ data: { session: { access_token: 'test-' + id, user: { id } } } })
const missing = { error: { code: 'PGRST205' } }
const cloud = (...ids) => ({ data: { user_id: userA, favorite_ids: ids, favorite_routes: ['private'] } })
const full = { data: { user_id: userA, favorite_location_ids: ['library'], interest_keywords: ['阅读'], favorite_priority: true, match_alerts: false } }
const headers = ['Authorization', 'Bearer test-' + userA]
beforeEach(() => {
  vi.resetAllMocks()
  mocks.session.mockResolvedValue(session(userA))
  mocks.read.mockImplementation(async table => table === 'campus_user_preferences' ? cloud('library') : missing)
})
afterEach(cleanup)

describe('cloud favorites compatibility', () => {
  it('reads only this account’s cloud favorites when the full notification table is missing', async () => {
    render(); await settle()
    expect(render()).toMatchObject({ status: 'favorites-only', favoritesReady: true, value: { favorite_location_ids: ['library'] } })
    expect(render().value).not.toHaveProperty('favorite_routes')
    expect(mocks.read).toHaveBeenLastCalledWith('campus_user_preferences', 'user_id,favorite_ids', { column: 'user_id', id: userA }, headers)
    await expect(render().save({ interest_keywords: ['阅读'] })).rejects.toThrow()
    expect(mocks.write).not.toHaveBeenCalled()
  })

  it('preserves the full-only API when the account table is missing', async () => {
    mocks.read.mockImplementation(async table => table === 'campus_user_preferences' ? missing : { data: null })
    render(); await settle()
    expect(render()).toMatchObject({ status: 'ready', favoritesReady: true })
    expect(mocks.read).toHaveBeenCalledTimes(2)
    mocks.write.mockResolvedValue(full)
    await render().setFavorite('library', true)
    expect(mocks.write).toHaveBeenLastCalledWith('campus_save_notification_preferences', { p_preferences: { add_favorite_location_ids: ['library'] } }, headers)
    await render().save({ interest_keywords: ['阅读'] })
    expect(mocks.write).toHaveBeenLastCalledWith('campus_save_notification_preferences', { p_preferences: { interest_keywords: ['阅读'] } }, headers)
    expect(render().value).toMatchObject({ interest_keywords: ['阅读'], favorite_location_ids: ['library'] })
  })

  it('separates account favorites used by AI chat from activity-only places when both tables exist', async () => {
    mocks.read.mockImplementation(async table => table === 'campus_user_preferences' ? cloud('library') : full)
    render(); await settle()
    expect(render().value).toMatchObject({ favorite_location_ids: ['library'], activity_location_ids: ['library'] })
    mocks.write.mockResolvedValueOnce(cloud()).mockResolvedValueOnce({ data: { ...full.data, interest_keywords: ['教学'] } })
    await Promise.all([render().setFavorite('library', false), render().save({ interest_keywords: ['教学'] })])
    expect(mocks.write.mock.calls[0]).toEqual(['campus_change_preferences', { p_action: 'remove_favorite', p_value: 'library' }, headers])
    expect(render().value).toMatchObject({ favorite_location_ids: [], activity_location_ids: ['library'], interest_keywords: ['教学'] })
    mocks.write.mockResolvedValueOnce({ data: { ...full.data, favorite_location_ids: [] } })
    await render().setActivityPlace('library', false)
    expect(mocks.write).toHaveBeenLastCalledWith('campus_save_notification_preferences', { p_preferences: { remove_favorite_location_ids: ['library'] } }, headers)
    expect(render().value.activity_location_ids).toEqual([])
    mocks.write.mockResolvedValueOnce(cloud('gym'))
    await render().setFavorite('gym', true)
    expect(render().value).toMatchObject({ favorite_location_ids: ['gym'], activity_location_ids: [] })
  })

  it('does not substitute the activity list when the account table returns permission denied', async () => {
    mocks.read.mockImplementation(async table => table === 'campus_user_preferences' ? { error: { code: '42501' } } : full)
    render(); await settle()
    expect(render().favoritesReady).toBe(false)
    await expect(render().setFavorite('library', false)).rejects.toThrow()
    expect(mocks.write).not.toHaveBeenCalled()
  })

  it('keeps a single add, single removal, and explicit append-only import separate and serialized', async () => {
    render(); await settle()
    const first = deferred()
    mocks.write.mockReturnValueOnce(first.promise).mockResolvedValueOnce(cloud('lake')).mockResolvedValueOnce(cloud('lake', 'gym'))
    const a = render().setFavorite('lake', true)
    const b = render().setFavorite('library', false)
    await settle()
    expect(mocks.write).toHaveBeenCalledTimes(1)
    first.resolve(cloud('library', 'lake'))
    await Promise.all([a, b])
    await render().syncFavorites(['gym', 'gym'])
    expect(mocks.write.mock.calls).toEqual([
      ['campus_change_preferences', { p_action: 'add_favorite', p_value: 'lake' }, headers],
      ['campus_change_preferences', { p_action: 'remove_favorite', p_value: 'library' }, headers],
      ['campus_change_preferences', { p_action: 'import', p_value: { favoriteIds: ['gym'], savedRoutes: [] } }, headers],
    ])
    expect(render().value.favorite_location_ids).toEqual(['lake', 'gym'])
  })

  it.each(['42501', '42703', 'network'])('does not choose a different store after error %s', async code => {
    mocks.read.mockResolvedValue({ error: { code } })
    render(); await settle()
    expect(render().favoritesReady).toBe(false)
    expect(mocks.read).toHaveBeenCalledTimes(1)
    await expect(render().setFavorite('library', true)).rejects.toThrow()
    expect(mocks.write).not.toHaveBeenCalled()
  })

  it('rejects invalid imports and unknown or silently omitted locations without claiming success', async () => {
    render(); await settle()
    await expect(render().syncFavorites('gym')).rejects.toThrow()
    await expect(render().setFavorite('library')).rejects.toThrow()
    await expect(render().syncFavorites(Array.from({ length: 101 }, (_, i) => String(i)))).rejects.toThrow()
    await expect(render().setFavorite('x'.repeat(121), true)).rejects.toThrow()
    expect(mocks.write).not.toHaveBeenCalled()
    mocks.write.mockResolvedValue(cloud('library'))
    await expect(render().syncFavorites(['unknown'])).rejects.toThrow()
    expect(render().error).toBeTruthy()
    expect(render().value.favorite_location_ids).toEqual(['library'])
    mocks.write.mockResolvedValue(cloud('library', 'gym'))
    await render().syncFavorites(['gym'])
    expect(render().error).toBe('')
  })

  it.each([null, { user_id: userB, favorite_ids: ['gym'] }, { user_id: userA, favorite_ids: [1] }])('refuses invalid save responses (%j)', async data => {
    render(); await settle()
    mocks.write.mockResolvedValue({ data })
    await expect(render().setFavorite('gym', true)).rejects.toThrow()
    expect(render().value.favorite_location_ids).toEqual(['library'])
  })

  it('refuses a stale callback after returning to the original account, and checks the current token before each write', async () => {
    render(); await settle()
    const first = render()
    mocks.session.mockResolvedValue(session(userB))
    await expect(first.setFavorite('library', false)).rejects.toThrow()
    render(userB); await settle()
    mocks.session.mockResolvedValue(session(userA))
    render(); await settle()
    await expect(first.setFavorite('library', false)).rejects.toThrow()
    expect(mocks.write).not.toHaveBeenCalled()
  })

  it('cancels queued work and ignores a late response after a user change', async () => {
    render(); await settle()
    const first = deferred()
    mocks.write.mockReturnValueOnce(first.promise)
    const results = Promise.allSettled([render().setFavorite('gym', true), render().setFavorite('lake', true)])
    await settle()
    mocks.session.mockResolvedValue(session(userB))
    mocks.read.mockResolvedValue({ data: null })
    render(userB); await settle()
    first.resolve(cloud('gym'))
    expect((await results).map(r => r.status)).toEqual(['rejected', 'rejected'])
    expect(mocks.write).toHaveBeenCalledTimes(1)
    expect(render(userB).value.favorite_location_ids).toEqual([])
  })
})
