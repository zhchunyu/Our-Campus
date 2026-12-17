import { requireSupabase } from './supabaseClient.js'

async function subscriptionToken(client, userId) {
  const { data, error } = await client.auth.getSession()
  const session = data?.session
  if (error || !userId || !session?.access_token || session.user?.id !== userId) {
    throw new Error('登录账号已变化，请重新确认订阅。')
  }
  return session.access_token
}

export async function setCampusSubscription({ userId, locationId, kind, enabled }, client = requireSupabase()) {
  // Inserts derive user_id from auth.uid(). Pin the checked session even if the SDK
  // switches accounts between building the query and dispatching the request.
  const token = await subscriptionToken(client, userId)
  const table = client.from('campus_subscriptions')
  const query = enabled
    ? table.insert({ location_id: locationId, kind })
    : table.delete().eq('user_id', userId).eq('location_id', locationId).eq('kind', kind)
  const { error } = await query.setHeader('Authorization', 'Bearer ' + token)
  if (error && !(enabled && error.code === '23505')) throw error
  await subscriptionToken(client, userId)
}
