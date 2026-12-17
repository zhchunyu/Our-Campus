import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
const current = vi.hoisted(() => ({ value: null }))
vi.mock('./useAiReminderPreferences.js', () => ({ useAiReminderPreferences: () => current.value }))
import { AiChatReminderPreferences, NotificationPreferences } from './NotificationPreferences.jsx'
const defaults = { enabled: false, use_favorites: true, match_lost: true, interest_keywords: [] }
beforeEach(() => { current.value = { status: 'ready', value: defaults, error: '', save: vi.fn(), refresh: vi.fn() } })
describe('cloud favorites controls', () => {
  const preferences = {
    status: 'favorites-only', favoritesReady: true, error: '', syncFavorites: vi.fn(), setFavorite: vi.fn(),
    value: { favorite_location_ids: ['library'], interest_keywords: [], match_alerts: true, favorite_priority: true },
  }
  const render = (overrides = {}) => renderToStaticMarkup(<NotificationPreferences preferences={{ ...preferences, ...overrides }}
    favoriteIds={['library', 'gym']} locations={[{ id: 'library', name: '图书馆' }]} run={vi.fn()} />)

  it('shows synchronized places and explicit import/remove choices without unsupported activity controls', () => {
    const html = render()
    expect(html).toContain('图书馆')
    expect(html).toContain('移除云端收藏')
    expect(html).toContain('同步本机 1 个收藏')
    expect(html).not.toContain('保存兴趣')
    expect(html).not.toContain('关注收藏地点的相关活动')
    expect(preferences.syncFavorites).not.toHaveBeenCalled()
    expect(preferences.setFavorite).not.toHaveBeenCalled()
  })

  it('makes activity interests independently removable when account favorites coexist', () => {
    const html = render({ status: 'ready', value: { ...preferences.value, activity_location_ids: ['lake'] } })
    expect(html).toContain('移除活动关注地点 lake')
    expect(html).toContain('移除云端收藏 图书馆')
    expect(html).toContain('添加活动关注地点 图书馆')
    expect(html).not.toContain('移除云端收藏 lake')
  })

  it('offers retry on failures, and keeps the full controls on supported deployments', () => {
    const error = render({ status: 'error', favoritesReady: false, error: '读取失败' })
    expect(error).toContain('读取失败')
    expect(error).toContain('重新读取云端收藏')
    expect(error).not.toContain('移除云端收藏')
    const full = render({ status: 'ready' })
    expect(full).toContain('保存兴趣')
    expect(full).toContain('关注收藏地点的相关活动')
  })
})

describe('public chat relevance reminder consent', () => {
  it('presents a separate off-by-default choice with explicit matching criteria', () => {
    const html = renderToStaticMarkup(<AiChatReminderPreferences userId="user" run={vi.fn()} />)
    expect(html).toContain('相关聊天提醒')
    expect(html).toContain('默认关闭')
    expect(html).toContain('已同步的收藏地点')
    expect(html).toContain('最多 8 个')
    expect(html).toContain('每个 2–16 字')
    expect(html).toContain('未经核实')
    expect(html.match(/checked=""/g)).toHaveLength(2)
  })
  it('disables changes while loading or saving and exposes upgrade errors with a retry', () => {
    current.value = { ...current.value, status: 'unavailable', error: '相关聊天提醒服务尚未升级，请稍后再试。' }
    const html = renderToStaticMarkup(<AiChatReminderPreferences userId="user" run={vi.fn()} />)
    expect(html).toContain('尚未升级')
    expect(html).toContain('重新读取')
    expect(html).toContain('disabled=""')
    expect(html).not.toContain('checked="" value="enabled"')
  })
})
