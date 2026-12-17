import { redactContact } from './ai-context.js'

// Shared browser / Edge policy. No environment, credentials or network access.
export const REQUEST_BYTES = 64_000
export const isGreeting = text => /^(?:你好|您好|嗨|哈喽|hello|hi)[\s!！。.,，?？～~]*$/iu.test(text.trim())

// Match only complete requests. Do not swallow dates, locations or second questions.
export function inboxIntent(text) {
  const value = text.replace(/[\s，,。.!！?？、：:]/gu, '')
  if (/^(?:请问|帮我查一下)?我订阅的(?:聊天)?(?:消息|通知)(?:有更新吗|有哪些更新|有新消息吗|有没有更新|更新了吗)$/.test(value)) {
    return { subscriptions: true, unread: true, chatOnly: value.includes('聊天') }
  }
  const replies = /回复我|给我的回复|我的回复通知|新回复|未读回复|我有(?:哪些|多少条|几条)?回复/.test(value)
  if (!replies && !(/我|未读/.test(value) && /消息|通知|提醒/.test(value))) return null
  if (/我回复|我给|我有回复我/.test(value)) return null
  const rest = value.replace(/请问|帮我|给我的回复|我的回复通知|回复我|给我的|有哪些|有没有|多少条|几条|多少|什么|哪些|最新|最近|未读|消息|通知|提醒|回复|查询|查一下|看一下|看看|告诉我|现在|目前|我的|有人|我|请|有|的|新|吗|呢|了|啥|一下/gu, '')
  if (rest) return null
  return { replies, unread: /未读|新(?:的)?(?:消息|通知|提醒|回复)/.test(value.replaceAll('最新', '')), count: /多少|几条/.test(value) }
}

// Recheck on the gateway as older clients send full history on every question.
export function relevantHistory(text, history = []) {
  if (!/^(?:那|那么)?(?:明天呢|后天呢|今天呢|下周呢|下一周呢|周[一二三四五六日天]呢|第\d{1,2}(?:教学)?周呢|还有呢|然后呢|再看看|继续|还有吗|再详细一点|怎么走|怎么去|在哪里|几点开门|那边呢|这里呢)[？?。！!]*$/u.test(text.trim())) return []
  const last = history.filter(turn => turn.role === 'user').at(-1)
  return last ? [{ role: 'user', content: redactContact(last.content).slice(0, 600) }] : []
}

export function contextNeeds(text, history = []) {
  const topic = [history.at(-1)?.content, text].join(' ')
  // A help or drafting request can name a feature without asking for its data.
  const help = /导入|导出|上传|同步|删除|清空|解绑|(?:怎么|如何|在哪|怎样).{0,6}(?:设置|操作|使用|打开|开启|关闭|取消|订阅|收藏|上报|报修|反馈)|(?:推送|消息|提醒|通知)设置/.test(topic)
  const drafting = /(?:帮我|给我|请|代|拟|改|续|撰)?写(?:一|个|份|条|信|篇|下|点|出|给)|润色|拟一|文案|范文|模板|例文/.test(topic)
  const general = /(?:大学|学校|专业|大学生).{0,8}(?:有哪些|什么|开设|开哪些).{0,4}(?:课|科目)|什么是|是什么意思/.test(topic)
  if (help || drafting || general) return { publicOnly: true }
  const personal = /与我相关|跟我有关|和我有关|与我有关|我的动态|我的行程/.test(topic)
  const schedule = /课表|下一节|下节课|有课|没课|第.{1,3}节课|教学周|第\s*\d{1,2}\s*周|哪节课|什么课|几节课|空课|空闲时间|学习安排|我的行程/.test(topic)
    || /(?:我|今天|明天|昨天|本周|这周|下周|周[一二三四五六日天]|几点|什么时候).{0,10}(?:课程|上课|下课)|(?:上课|下课).{0,5}时间/.test(topic)
  return {
    timetable: schedule,
    favorites: personal || /收藏|关注的地点|关注的地方/.test(topic),
    route: /路线|导航|路径|沿途|怎么走|怎么去|绕路|从这|我的行程/.test(topic),
    savedRoutes: /(?:我的|收藏|保存|常用).{0,6}(?:路线|路径)/.test(topic),
    location: /当前位置|我在哪|我现在在哪|附近|周围|这里|这儿|离我|从这|怎么走|怎么去|就近|我现在在/.test(topic),
    notices: personal || /回复我|(?:新|未读|给我的)回复|未读|(?:我的|我有|给我|我收到|我订阅|我的?新|和我相关).{0,10}(?:消息|提醒|通知)|(?:消息|提醒|通知).{0,8}(?:影响我|跟我|与我)/.test(topic),
    reports: personal || /我(?:的|曾经|刚刚?|之前|上次|最近|提交的)?(?:上报|报修|反馈|发布|发的|提交)|报修进度/.test(topic),
  }
}

export function selectClientContext(value, needs) {
  if (!value || !(needs.timetable || needs.favorites || needs.route || needs.location)) return undefined
  const selected = { capturedAt: value.capturedAt, locationSource: 'unknown' }
  if (needs.location && ['user_selected', 'nearby_estimate'].includes(value.locationSource)) {
    selected.locationSource = value.locationSource
    selected.currentLocationId = value.currentLocationId
    selected.locationCapturedAt = value.locationCapturedAt
  }
  if (needs.timetable) selected.timetable = value.timetable
  if (needs.favorites) selected.favoriteIds = value.favoriteIds
  if (needs.route) selected.route = value.route
  return selected
}

export function auvRequestBody({ text, mode, locationId, history, context }) {
  const request = { text, mode, locationId: locationId || null }
  if (mode !== 'chat' || isGreeting(text) || inboxIntent(text)) return request
  const turns = relevantHistory(text, history)
  return { ...request, history: turns, clientContext: selectClientContext(context, contextNeeds(text, turns)) }
}
