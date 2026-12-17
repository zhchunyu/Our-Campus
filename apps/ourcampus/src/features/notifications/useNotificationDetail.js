import { useEffect, useRef, useState } from 'react'
import { requireSupabase } from '../../data/supabaseClient.js'
import { eventReportImagePaths, informationError } from '../../data/campusInformation.js'
import { getHallNotificationMessage, getCurrentHallNotificationDetail } from '../../data/hallNotifications.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function loadTarget(notice, current) {
  if (notice.related_type === 'message') return getHallNotificationMessage(notice)
  if (notice.related_type === 'event') {
    const { data, error } = await requireSupabase().from('campus_events').select('*').eq('id', notice.related_id).maybeSingle()
    if (error) throw error
    if (!current() || !data) return null
    const reports = await requireSupabase().from('campus_reports').select('event_id,status,details')
      .eq('event_id', data.id).eq('status', 'published').order('created_at', { ascending: false }).limit(20)
    if (reports.error) throw reports.error
    return { ...data, imagePaths: eventReportImagePaths(reports.data, data.id) }
  }
  if (['lost-found', 'feedback'].includes(notice.related_type)) {
    const { data, error } = await requireSupabase().from('campus_reports').select('*').eq('id', notice.related_id).maybeSingle()
    if (error) throw error
    return data
  }
  return null
}

export function useNotificationDetail({ userId, noticeId, noticeOpenSeq, information, onOpen, setError }) {
  const [opened, setOpened] = useState(null)
  const detail = opened?.detail ?? null
  const pending = useRef(null)
  const cancel = () => { pending.current = null }
  const dismiss = () => { cancel(); setOpened(null) }

  // A push tap and an inbox tap compete for the same view. Only the latest
  // request can show a detail, report an error or mark its notification read.
  const showNotice = async source => {
    if (!userId || !source) return
    const request = { id: typeof source === 'string' ? source : source.id }
    pending.current = request
    const current = () => pending.current === request
    setOpened(null)
    setError('')
    try {
      let notice = source
      if (typeof source === 'string') {
        const { data, error } = await requireSupabase().from('notifications').select('*')
          .eq('id', source).eq('recipient_id', userId).maybeSingle()
        if (!current()) return
        if (error) throw error
        notice = data
      }
      if (notice?.recipient_id !== userId || notice.id !== request.id) {
        throw new Error('这条通知已移除，或不属于当前账号。')
      }
      const target = await loadTarget(notice, current)
      if (!current()) return
      setOpened({ request, detail: { notice, target } })
      onOpen()
      await information.markRead(notice.id)
    } catch (error) {
      if (current()) setError(informationError(error))
    }
  }

  useEffect(() => {
    dismiss()
    if (userId && UUID.test(noticeId ?? '')) showNotice(noticeId)
    return cancel
  }, [noticeId, noticeOpenSeq, userId])

  const chatRequest = detail?.notice.related_type === 'message' ? opened.request : null
  useEffect(() => {
    if (!chatRequest || !userId || pending.current !== chatRequest) return undefined
    let live = true
    const refresh = async () => {
      try {
        const current = await getCurrentHallNotificationDetail(detail.notice, userId)
        if (!live || pending.current !== chatRequest) return
        setOpened(current ? { request: chatRequest, detail: current } : null)
        if (!current) setError('这条聊天消息已撤回，或聊天提醒已取消。')
      } catch (error) {
        if (!live || pending.current !== chatRequest) return
        setOpened(null)
        setError(informationError(error))
      }
    }
    refresh()
    return () => { live = false }
  }, [chatRequest, userId, information.notices])

  return { detail, showNotice, dismiss }
}
