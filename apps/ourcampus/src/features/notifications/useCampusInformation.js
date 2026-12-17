import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../data/supabaseClient.js'
import { listActiveInformationEvents, informationError } from '../../data/campusInformation.js'

const EMPTY = {
  ownerId: null, notices: [], unread: 0, more: false, inboxStatus: 'idle', noticeError: '', countError: '',
  reports: [], subscriptions: [], events: [], status: 'idle', error: '',
}

// At most one running read and one trailing read per resource. A write that
// invalidates a running snapshot must wait for the trailing read, not the stale one.
function coalesceReads(read) {
  let current, pending
  const start = () => {
    pending = null
    current = read().finally(() => { current = null })
    return current
  }
  return () => {
    if (pending) return pending
    if (!current) return start()
    pending = current.then(start)
    return pending
  }
}

async function fetchNotices(userId) {
  const { data, error } = await supabase.from('notifications').select('*').eq('recipient_id', userId)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(50)
  if (error) throw error
  return { notices: data, more: data.length === 50, inboxStatus: 'ready', noticeError: '' }
}

async function fetchUnread(userId) {
  const { count, error } = await supabase.from('notifications').select('id', { count: 'exact', head: true })
    .eq('recipient_id', userId).is('read_at', null)
  if (error) throw error
  return { unread: count ?? 0, countError: '' }
}

async function fetchCampusData(userId) {
  const [reports, subscriptions, events] = await Promise.all([
    supabase.from('campus_reports').select('*').order('created_at', { ascending: false }).limit(100),
    supabase.from('campus_subscriptions').select('*').eq('user_id', userId),
    listActiveInformationEvents(),
  ])
  if (reports.error || subscriptions.error) throw reports.error || subscriptions.error
  return { reports: reports.data, subscriptions: subscriptions.data, events, status: 'ready', error: '' }
}

export function useCampusInformation(userId) {
  const [state, setState] = useState(EMPTY)
  const owner = useRef({ userId })
  if (owner.current.userId !== userId) owner.current = { userId }
  const session = owner.current
  const refresh = useCallback(async () => {
    if (owner.current === session) await session.refresh?.()
  }, [session])

  useEffect(() => {
    const status = userId ? 'loading' : 'idle'
    setState({ ...EMPTY, ownerId: userId, status, inboxStatus: status })
    if (!supabase || !userId) return undefined
    let live = true
    const active = () => live && owner.current === session
    const reader = (fetch, failure) => coalesceReads(async () => {
      if (!active()) return
      let patch
      try { patch = await fetch(userId) }
      catch (error) { patch = failure(informationError(error)) }
      if (active()) setState(previous => previous.ownerId === userId ? { ...previous, ...patch } : previous)
    })
    const notices = reader(fetchNotices, noticeError => ({ inboxStatus: 'error', noticeError }))
    const count = reader(fetchUnread, countError => ({ countError }))
    const campus = reader(fetchCampusData, error => ({ status: 'error', error }))
    const inbox = () => Promise.all([notices(), count()])
    session.inbox = inbox
    session.refresh = () => Promise.all([inbox(), campus()])

    // A fixed window bounds latency even when the hall receives continuous replies.
    let timer
    const scheduled = new Set()
    const schedule = read => {
      if (!active()) return
      scheduled.add(read)
      if (timer != null) return
      timer = setTimeout(() => {
        timer = null
        scheduled.forEach(task => task())
        scheduled.clear()
      }, 250)
    }
    const changed = () => { schedule(inbox); schedule(campus) }
    const channel = supabase.channel(`campus-information:${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: `recipient_id=eq.${userId}` }, () => schedule(inbox))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'campus_reports' }, () => schedule(campus))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'campus_events' }, () => schedule(campus))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'campus_subscriptions', filter: `user_id=eq.${userId}` }, () => schedule(campus))
      .subscribe((status) => { if (status === 'SUBSCRIBED') changed() })
    refresh()
    const poll = setInterval(changed, 30000)
    const resumed = () => { if (document.visibilityState === 'visible') changed() }
    window.addEventListener('online', changed); document.addEventListener('visibilitychange', resumed)
    return () => {
      live = false
      session.inbox = null; session.refresh = null
      clearTimeout(timer); clearInterval(poll)
      supabase.removeChannel(channel)
      window.removeEventListener('online', changed); document.removeEventListener('visibilitychange', resumed)
    }
  }, [userId, session, refresh])

  const markRead = useCallback(async (id) => {
    if (owner.current !== session || !session.inbox) return
    const query = supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('recipient_id', userId).is('read_at', null)
    const { error } = await (id ? query.eq('id', id) : query)
    if (error) throw error
    await session.inbox?.()
  }, [userId, session])
  const loadMore = useCallback(async () => {
    const last = state.notices.at(-1)
    if (owner.current !== session || !session.inbox || state.ownerId !== userId || !last || !state.more) return
    const { data, error } = await supabase.from('notifications').select('*').eq('recipient_id', userId)
      .or(`created_at.lt.${last.created_at},and(created_at.eq.${last.created_at},id.lt.${last.id})`)
      .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(50)
    if (error) throw error
    if (owner.current !== session || !session.inbox) return
    setState(s => s.notices !== state.notices ? s : {
      ...s, notices: [...s.notices, ...data.filter(n => !s.notices.some(old => old.id === n.id))], more: data.length === 50,
    })
  }, [session, userId, state.ownerId, state.notices, state.more])
  const status = userId ? 'loading' : 'idle'
  const visible = state.ownerId === userId ? state : { ...EMPTY, status, inboxStatus: status }
  return { ...visible, inboxError: visible.noticeError || visible.countError, refresh, markRead, loadMore }
}
