import { useEffect, useState } from 'react'
import { parseAiReminderInterestKeywords } from '../../data/aiReminderPreferences.js'
import { useAiReminderPreferences } from './useAiReminderPreferences.js'

export function AiChatReminderPreferences({ userId, busy, run }) {
  const preferences = useAiReminderPreferences(userId)
  const [keywords, setKeywords] = useState('')
  const interests = JSON.stringify(preferences.value.interest_keywords)
  useEffect(() => { setKeywords(preferences.value.interest_keywords.join('、')) }, [interests, userId])
  const disabled = busy || preferences.status !== 'ready'
  const saveKeywords = (event) => {
    event.preventDefault()
    run(async () => {
      await preferences.save({ interest_keywords: parseAiReminderInterestKeywords(keywords) })
    }, '相关聊天提醒的兴趣已保存。')
  }
  return <section className="information-card information-preferences">
    <h3>相关聊天提醒</h3>
    <p>默认关闭。开启后，AI 理解新公开聊天的类型、明确地点和有限关键词，再按你的选择查找与你有关的消息。</p>
    {preferences.status === 'loading' && <p role="status">正在读取相关聊天提醒设置…</p>}
    {preferences.error && <p className="information-small" role="status">{preferences.error}</p>}
    <label className="information-consent"><input type="checkbox" disabled={disabled} checked={preferences.value.enabled}
      onChange={(event) => {
        const enabled = event.target.checked
        run(() => preferences.save({ enabled }), enabled ? '相关聊天提醒已开启。' : '相关聊天提醒已关闭。')
      }} />开启与我有关的公开聊天提醒</label>
    <label className="information-consent"><input type="checkbox" disabled={disabled} checked={preferences.value.use_favorites}
      onChange={(event) => { const use_favorites = event.target.checked; run(() => preferences.save({ use_favorites }), '收藏地点匹配设置已保存。') }} />匹配账号已同步的收藏地点</label>
    <label className="information-consent"><input type="checkbox" disabled={disabled} checked={preferences.value.match_lost}
      onChange={(event) => { const match_lost = event.target.checked; run(() => preferences.save({ match_lost }), '失物线索匹配设置已保存。') }} />匹配我仍在寻找或招领的失物信息</label>
    <form onSubmit={saveKeywords}><label>明确关注的兴趣词<input value={keywords} onChange={(event) => setKeywords(event.target.value)} disabled={disabled}
      maxLength={300} placeholder="例如：阅读、篮球、志愿活动" /><small>最多 8 个，每个 2–16 字，用顿号或逗号分隔；留空则不按兴趣词匹配。</small></label>
      <button className="information-primary" disabled={disabled}>保存聊天提醒兴趣</button></form>
    <small>也会参考你明确订阅的校园信息类别和地点；不会为你推断兴趣。消息来自公开聊天，未经核实。关闭后停止相关提醒；不补发开启前的旧聊天。上方按地区开启的聊天新消息提醒单独管理。</small>
    <button type="button" className="information-text-button" disabled={busy || preferences.status === 'loading'} onClick={() => run(() => preferences.refresh())}>重新读取设置</button>
  </section>
}

export function NotificationPreferences({ preferences, favoriteIds = [], locations = [], busy, run }) {
  const cloudIds = preferences.value.favorite_location_ids
  const pending = [...new Set(favoriteIds)].filter(id => !cloudIds.includes(id)).slice(0, 100)
  return <>
    <section className="information-card information-preferences">
      <h3>云端收藏地点</h3>
      {preferences.error && <p className="information-small" role="status">{preferences.error}</p>}
      {preferences.status === 'loading' && <p role="status">正在读取云端收藏…</p>}
      {preferences.favoritesReady && <>
        <p>云端连接正常时，新增或取消收藏会同步到当前账号。以前的本机收藏可手动追加，不会覆盖云端收藏或路线。</p>
        {(preferences.status === 'favorites-only' || preferences.value.activity_location_ids) && <small>如需按收藏地点匹配公开聊天，请在上方开启相关聊天提醒并勾选收藏地点匹配。</small>}
        {cloudIds.length === 0 && <p className="information-small">这个账号还没有云端收藏。</p>}
        {cloudIds.map(id => {
          const name = locations.find(place => place.id === id)?.name ?? id
          return <div className="information-subscription" key={id}><span>{name}</span>
            <button type="button" className="information-text-button" disabled={busy} aria-label={`移除云端收藏 ${name}`}
              onClick={() => run(() => preferences.setFavorite(id, false), '已移除云端收藏，本机收藏仍保留。')}>仅从云端移除</button>
          </div>
        })}
        {pending.length > 0 && <button type="button" className="information-primary" disabled={busy}
          onClick={() => run(() => preferences.syncFavorites(pending), `已将本机 ${pending.length} 个收藏追加到当前账号。`)}>同步本机 {pending.length} 个收藏</button>}
      </>}
      <button type="button" className="information-text-button" disabled={busy || preferences.status === 'loading'}
        onClick={() => run(() => preferences.refresh())}>重新读取云端收藏</button>
    </section>
    {preferences.status === 'ready' && <CampusInterestPreferences preferences={preferences} locations={locations} busy={busy} run={run} />}
  </>
}

function CampusInterestPreferences({ preferences, locations, busy, run }) {
  const activityIds = preferences.value.activity_location_ids
  const [keywords, setKeywords] = useState('')
  const interests = JSON.stringify(preferences.value.interest_keywords)
  useEffect(() => { setKeywords(preferences.value.interest_keywords.join('、')) }, [interests])
  const disabled = busy || preferences.status !== 'ready'
  const saveInterests = (event) => {
    event.preventDefault()
    run(async () => {
      const values = [...new Set(keywords.split(/[、,，;；\n]/).map((v) => v.trim()).filter(Boolean))]
      if (values.length > 12 || values.some((v) => v.length < 2 || v.length > 20)) throw new Error('请填写最多 12 个兴趣词，每个 2–20 字。')
      await preferences.save({ interest_keywords: values })
    }, '兴趣已保存，之后只对相关的新动态提醒。')
  }
  return <section className="information-card information-preferences">
    <h3>只提醒重要和与你相关的事</h3>
    <p>这里接收重要校园通知、可能匹配的失物线索，以及关注地点或明确兴趣相关的动态。聊天新消息可在上方按地区开启。</p>
    <label className="information-consent"><input type="checkbox" disabled={disabled} checked={preferences.value.match_alerts} onChange={(e) => run(() => preferences.save({ match_alerts: e.target.checked }), '失物匹配提醒偏好已保存。')} />提醒与我发布的失物信息可能匹配的线索</label>
    <label className="information-consent"><input type="checkbox" disabled={disabled} checked={preferences.value.favorite_priority} onChange={(e) => run(() => preferences.save({ favorite_priority: e.target.checked }), '收藏地点提醒偏好已保存。')} />{activityIds ? '接收以下关注地点的活动与动态' : '关注收藏地点的相关活动与动态'}</label>
    {activityIds && <>
      <small>活动关注地点与账号收藏分开管理。移除账号收藏会停止按该收藏匹配聊天，仍关注的活动地点请在这里单独移除。</small>
      {[...new Set([...activityIds, ...preferences.value.favorite_location_ids])].map(id => {
        const name = locations.find(place => place.id === id)?.name ?? id
        const active = activityIds.includes(id)
        return <div className="information-subscription" key={id}><span>{name}</span>
          <button type="button" className="information-text-button" disabled={disabled}
            aria-label={(active ? '移除' : '添加') + '活动关注地点 ' + name}
            onClick={() => run(() => preferences.setActivityPlace(id, !active), active ? '已移除活动关注地点。' : '已添加活动关注地点。')}>
            {active ? '移除活动关注' : '添加活动关注'}
          </button>
        </div>
      })}
    </>}
    <form onSubmit={saveInterests}><label>我的兴趣<input value={keywords} onChange={(e) => setKeywords(e.target.value)} disabled={disabled} maxLength={260} placeholder="例如：阅读、篮球、志愿活动" /><small>用顿号或逗号分隔；不填写则不按兴趣词推荐。</small></label><button className="information-primary" disabled={disabled}>保存兴趣</button></form>
  </section>
}
