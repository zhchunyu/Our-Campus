import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../data/supabaseClient.js'

export const DEFAULT_NOTIFICATION_PREFERENCES = { favorite_location_ids: [], interest_keywords: [], favorite_priority: true, match_alerts: true }
const fullColumns = 'user_id,favorite_location_ids,interest_keywords,favorite_priority,match_alerts'
const missingTable = error => ['42P01', 'PGRST205'].includes(error?.code)
const canSync = status => status === 'ready' || status === 'favorites-only'
const changed = () => Object.assign(new Error('账号已变化，请重新打开通知设置。'), { name: 'AbortError' })
const invalid = () => new Error('云端未确认本次设置，请重新读取后重试。')
const validId = id => typeof id === 'string' && id.trim() !== '' && [...id].length <= 120

function checkedPreferences(row, userId, status) {
  const ids = status === 'ready' ? row?.favorite_location_ids : row?.favorite_ids
  if (row?.user_id !== userId || !Array.isArray(ids) || !ids.every(validId)) throw invalid()
  const favorite_location_ids = [...new Set(ids)]
  if (status === 'favorites-only') return { ...DEFAULT_NOTIFICATION_PREFERENCES, favorite_location_ids }
  const { interest_keywords, favorite_priority, match_alerts } = row
  if (typeof match_alerts !== 'boolean' || typeof favorite_priority !== 'boolean'
      || !Array.isArray(interest_keywords) || !interest_keywords.every(word => typeof word === 'string')) throw invalid()
  return { favorite_location_ids, interest_keywords, favorite_priority, match_alerts }
}

// Pin both reads and writes to the expected actor. The RPC takes its identity from auth.uid().
async function tokenFor(actor) {
  if (!actor.live) throw changed()
  const { data, error } = await supabase.auth.getSession()
  if (error || !actor.live || !data?.session?.access_token || data.session.user?.id !== actor.userId) throw changed()
  return 'Bearer ' + data.session.access_token
}

async function readPreferences(actor) {
  const token = await tokenFor(actor)
  const read = (table, columns) => {
    if (!actor.live) throw changed()
    return supabase.from(table).select(columns).eq('user_id', actor.userId).maybeSingle().setHeader('Authorization', token)
  }
  // SQL 14 matches activity places. SQL 20 and AUV read the account table.
  // A missing row is an empty list. Only a missing table changes the write path.
  const activity = await read('campus_notification_preferences', fullColumns)
  if (activity.error && !missingTable(activity.error)) throw activity.error
  const account = await read('campus_user_preferences', 'user_id,favorite_ids')
  if (account.error && (!missingTable(account.error) || activity.error)) throw account.error
  await tokenFor(actor)
  const preferences = (source, status) => source.data === null
    ? DEFAULT_NOTIFICATION_PREFERENCES : checkedPreferences(source.data, actor.userId, status)
  if (activity.error) return { status: 'favorites-only', value: preferences(account, 'favorites-only') }
  const value = preferences(activity, 'ready')
  if (account.error) return { status: 'ready', value }
  return { status: 'ready', value: {
    ...value, activity_location_ids: value.favorite_location_ids,
    favorite_location_ids: preferences(account, 'favorites-only').favorite_location_ids,
  } }
}

async function writePreferences(actor, status, separate, action, payload, activityOnly) {
  const patchOnly = action === 'preferences'
  if (!canSync(status) || (patchOnly && status !== 'ready') || (activityOnly && !separate)) throw new Error('此账号暂时无法保存这项设置。')
  const useActivityApi = status === 'ready' && (!separate || patchOnly || activityOnly)
  if (action === 'import' && !Array.isArray(payload)) throw new Error('请检查待同步地点的列表。')
  const ids = patchOnly ? [] : [...new Set(action === 'import' ? payload : [payload])]
  if (!patchOnly && (!ids.length || !ids.every(validId) || ids.length > 100)) throw new Error('请一次同步 1–100 个有效地点。')
  const remove = action === 'remove_favorite'
  const token = await tokenFor(actor)
  if (!actor.live || actor.status !== status || actor.separate !== separate) throw changed()
  const rpc = useActivityApi
    ? supabase.rpc('campus_save_notification_preferences', {
      p_preferences: patchOnly ? payload : { [remove ? 'remove_favorite_location_ids' : 'add_favorite_location_ids']: ids },
    })
    : supabase.rpc('campus_change_preferences', {
      p_action: action, p_value: action === 'import' ? { favoriteIds: ids, savedRoutes: [] } : ids[0],
    })
  const { data, error } = await rpc.setHeader('Authorization', token)
  await tokenFor(actor)
  if (error) throw new Error(patchOnly ? '通知偏好保存失败，请重试。' : '云端收藏同步失败，请检查网络和地点后重试。')
  const row = Array.isArray(data) && data.length === 1 ? data[0] : data
  const value = checkedPreferences(row, actor.userId, useActivityApi ? 'ready' : 'favorites-only')
  if (ids.some(id => value.favorite_location_ids.includes(id) === remove)) throw invalid()
  if (!separate) return value
  const { favorite_location_ids, ...settings } = value
  return useActivityApi ? { ...settings, activity_location_ids: favorite_location_ids } : { favorite_location_ids }
}

export function useNotificationPreferences(userId) {
  const [state, setState] = useState({ ownerId: null, status: 'idle', value: DEFAULT_NOTIFICATION_PREFERENCES, error: '' })
  const owner = useRef({ userId })
  if (owner.current.userId !== userId) {
    owner.current.live = false
    owner.current = { userId }
  }
  const actor = owner.current
  const refresh = useCallback(async () => {
    if (!actor.live) return
    const ticket = ++actor.read
    try {
      const result = await readPreferences(actor)
      if (!actor.live || actor.read !== ticket) return
      actor.status = result.status
      actor.separate = Array.isArray(result.value.activity_location_ids)
      setState({ ownerId: userId, ...result, error: '' })
    } catch (error) {
      if (!actor.live || actor.read !== ticket) return
      actor.status = missingTable(error) ? 'unavailable' : 'error'
      setState({ ownerId: userId, status: actor.status, value: DEFAULT_NOTIFICATION_PREFERENCES,
        error: missingTable(error) ? '云端收藏服务尚未启用，原有校园消息仍可使用。' : '暂时无法读取云端收藏和通知设置，请重试。' })
    }
  }, [actor, userId])
  useEffect(() => {
    actor.live = Boolean(supabase && userId)
    actor.read = (actor.read ?? 0) + 1
    actor.writes = Promise.resolve()
    actor.status = userId ? 'loading' : 'idle'
    setState({ ownerId: userId, status: actor.status, value: DEFAULT_NOTIFICATION_PREFERENCES, error: '' })
    refresh()
    return () => { actor.live = false; actor.read++ }
  }, [actor, userId, refresh])

  const visible = state.ownerId === userId ? state : { status: userId ? 'loading' : 'idle', value: DEFAULT_NOTIFICATION_PREFERENCES, error: '' }
  const write = (action, payload, activityOnly = false) => {
    const status = visible.status
    const separate = Array.isArray(visible.value.activity_location_ids)
    if (!actor.live || actor.status !== status) return Promise.reject(changed())
    const next = actor.writes.catch(() => {}).then(async () => {
      if (!actor.live || actor.status !== status || actor.separate !== separate) throw changed()
      try {
        const patch = await writePreferences(actor, status, separate, action, payload, activityOnly)
        if (!actor.live || actor.status !== status || actor.separate !== separate) throw changed()
        actor.read++
        setState(previous => previous.ownerId !== userId ? previous : {
          ...previous, value: { ...previous.value, ...patch }, error: '',
        })
      } catch (error) {
        if (actor.live && actor.status === status) setState(previous => ({ ...previous, error: error.message }))
        throw error
      }
    })
    actor.writes = next
    return next
  }
  return { ...visible, favoritesReady: canSync(visible.status), refresh,
    save: patch => write('preferences', patch),
    setFavorite: (id, enabled) => typeof enabled === 'boolean'
      ? write(enabled ? 'add_favorite' : 'remove_favorite', id)
      : Promise.reject(new Error('请确认收藏操作。')),
    setActivityPlace: (id, enabled) => typeof enabled === 'boolean'
      ? write(enabled ? 'add_favorite' : 'remove_favorite', id, true)
      : Promise.reject(new Error('请确认活动地点。')),
    syncFavorites: ids => write('import', ids),
  }
}
