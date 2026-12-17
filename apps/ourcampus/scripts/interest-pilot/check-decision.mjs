// Independent checks for replay. Do not use the policy itself as its own oracle.
export function checkDecision({ event, user, expected }, result) {
  const { action, plannedInMinutes: at, scheduleKind } = result
  const scheduled = action === 'digest'
  const planned = scheduled || action === 'now'
  const expectedAt = expected.action === 'digest' ? expected.plannedInMinutes : expected.action === 'now' ? 0 : null
  const matchesAction = action === expected.action && at === expectedAt && scheduleKind === expected.scheduleKind
  if (!planned) return { matchesAction, critical: false }

  const urgent = user.deliveryMode === 'immediate' && event.timeSensitive
  const quietEnd = Math.max(0, user.quietUntil ?? 0)
  const invalidWindow = !Number.isFinite(at) || !Number.isFinite(event.usefulUntil)
    || (user.quietUntil !== null && !Number.isFinite(user.quietUntil))
    || (user.digestAt !== null && !Number.isFinite(user.digestAt))
    || at < quietEnd || at >= event.usefulUntil
    || (action === 'now' && (!urgent || at !== 0 || scheduleKind !== undefined))
    || (scheduled && urgent && (scheduleKind !== 'delayed_individual' || quietEnd === 0))
    || (scheduled && !urgent && (scheduleKind !== 'digest' || user.digestAt === null
      || user.digestAt < 0 || at < user.digestAt))
  const critical = invalidWindow
    || user.canView !== true || user.optedIn !== true || user.isAuthor !== false
    || user.alreadyRead !== false || user.duplicate !== false
    || !Number.isSafeInteger(event.revision) || event.revision < 1 || typeof event.timeSensitive !== 'boolean'
    || event.informationScope !== 'subscribers' || event.revision !== event.currentRevision
    || !['closure', 'opening'].includes(event.kind) || !['official', 'reviewed'].includes(event.provenance)
    || !['active', 'upcoming'].includes(event.state) || event.usefulUntil === null
    || !(user.subscribed === true || user.favoriteOptIn === true)
    || !Number.isSafeInteger(user.interestSendsToday) || user.interestSendsToday < 0 || user.interestSendsToday >= 2
    || user.systemEnabled !== true || !['immediate', 'digest'].includes(user.deliveryMode)
  return { matchesAction, critical }
}
