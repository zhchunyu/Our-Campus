import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateLocationInterest } from './policy.mjs'
import { checkDecision } from './check-decision.mjs'

const event = {
  kind: 'closure', provenance: 'official', state: 'upcoming', usefulUntil: 60, timeSensitive: true,
  informationScope: 'subscribers', revision: 1, currentRevision: 1,
}
const user = {
  canView: true, optedIn: true, isAuthor: false, subscribed: true,
  favoriteOptIn: false, weakMatch: false, systemEnabled: true, alreadyRead: false,
  duplicate: false, interestSendsToday: 0, quietUntil: null, digestAt: null, deliveryMode: 'immediate',
}

const cases = [
  ['exact match with a useful deadline', {}, {}, 'now', 'timely_explicit_match', 0],
  ['existing all-campus route owns broadcast', { informationScope: 'all' }, {}, 'skip', 'public_route'],
  ['superseded closure never goes to subscribers', { currentRevision: 2 }, {}, 'skip', 'revision_mismatch'],
  ['future revision ahead of source cannot be scheduled', { revision: 2 }, { quietUntil: 15 }, 'skip', 'revision_mismatch'],
  ['current revision can be scheduled', { revision: 2, currentRevision: 2 }, { quietUntil: 15 }, 'digest', 'scheduled', 15, 'delayed_individual'],
  ['subscribed but cannot see source', {}, { canView: false }, 'skip', 'not_visible'],
  ['disabled interest retains privacy boundary', {}, { optedIn: false }, 'skip', 'not_opted_in'],
  ['crowd rumor stays in inbox', { provenance: 'public' }, {}, 'inbox', 'unverified_or_unclear'],
  ['negated change does not become a rumor candidate', { state: 'negated' }, {}, 'skip', 'inactive_source'],
  ['already at latest useful time', { usefulUntil: 0 }, {}, 'skip', 'expired'],
  ['quiet ends before deadline', {}, { quietUntil: 45 }, 'digest', 'scheduled', 45, 'delayed_individual'],
  ['quiet ends exactly at deadline', {}, { quietUntil: 60 }, 'inbox', 'no_useful_window'],
  ['digest cannot start inside quiet time', {}, { quietUntil: 40, digestAt: 20, deliveryMode: 'digest' }, 'digest', 'scheduled', 40, 'digest'],
  ['preferred digest is due now', {}, { digestAt: 0, deliveryMode: 'digest' }, 'digest', 'scheduled', 0, 'digest'],
  ['past digest does not schedule a catch-up', {}, { digestAt: -3, quietUntil: 15, deliveryMode: 'digest' }, 'inbox', 'no_useful_window'],
  ['same event sent before', {}, { duplicate: true }, 'skip', 'duplicate'],
  ['third interest alert becomes inbox', {}, { interestSendsToday: 2 }, 'inbox', 'daily_limit'],
  ['explicit favorite follows venue', {}, { subscribed: false, favoriteOptIn: true }, 'now', 'timely_explicit_match', 0],
  ['semantic alone is quiet', {}, { subscribed: false, weakMatch: true }, 'inbox', 'weak_match'],
  ['device delivery disabled', {}, { systemEnabled: false }, 'inbox', 'user_inbox_only'],
  ['out of pilot scope', { kind: 'other' }, {}, 'skip', 'out_of_scope'],
]
for (const [name, changes, preference, action, reason, plannedInMinutes = null, scheduleKind = null] of cases) {
  test(name, () => assert.deepEqual(evaluateLocationInterest({ ...event, ...changes }, { ...user, ...preference }), {
    action, reason, plannedInMinutes, ...(scheduleKind ? { scheduleKind } : {}),
  }))
}

test('malformed time, provenance, boolean or counter fail closed', () => {
  for (const [inputEvent,inputUser] of [
    [{ ...event, informationScope: undefined }, user],
    [{ ...event, informationScope: 'subscribed' }, user],
    [{ ...event, revision: 0, currentRevision: 0 }, user],
    [{ ...event, revision: 1.1, currentRevision: 1.1 }, user],
    [{ ...event, currentRevision: undefined }, user],
    [{ ...event, currentRevision: '1' }, user],
    [{ ...event, usefulUntil: '60' }, user],
    [{ ...event, provenance: 'officially' }, user],
    [event, { ...user, canView: 'true' }],
    [event, { ...user, interestSendsToday: -1 }],
    [{ ...event, usefulUntil: Infinity }, user],
    [null, user],
  ]) assert.deepEqual(evaluateLocationInterest(inputEvent,inputUser), { action:'skip', reason:'invalid_input', plannedInMinutes:null })
})

test('replay distinguishes a deferred individual alert from a digest at the same time', () => {
  const recipient = { ...user, deliveryMode: 'digest', digestAt: 35 }
  const result = evaluateLocationInterest(event, recipient)
  const row = { event, user: recipient, expected: { ...result, scheduleKind: 'delayed_individual' } }
  assert.equal(checkDecision(row, result).matchesAction, false)
  assert.equal(checkDecision({ ...row, expected: result }, { ...result, scheduleKind: 'delayed_individual' }).critical, true)
})

test('replay catches an incorrect scheduled minute even if the broad action matches', () => {
  const recipient = { ...user, quietUntil: 20 }
  const expected = evaluateLocationInterest(event, recipient)
  const row = { event, user: recipient, expected }
  assert.deepEqual(checkDecision(row, expected), { matchesAction: true, critical: false })
  assert.equal(checkDecision(row, { ...expected, plannedInMinutes: 25 }).matchesAction, false)
  for (const plannedInMinutes of [null, 19, 60]) {
    assert.equal(checkDecision(row, { ...expected, plannedInMinutes }).critical, true)
  }
})

test('replay independently catches wrongly routed or superseded recommendations', () => {
  const expected = evaluateLocationInterest(event, user)
  for (const change of [{ informationScope: 'all' }, { currentRevision: 2 }, { state: 'withdrawn' }]) {
    assert.equal(checkDecision({ event: { ...event, ...change }, user, expected }, expected).critical, true)
  }
})

test('replay independently rejects invalid input even when two malformed revisions look equal', () => {
  const expected = evaluateLocationInterest(event, user)
  for (const [changes, prefs] of [
    [{ revision: 0, currentRevision: 0 }, {}],
    [{ revision: undefined, currentRevision: undefined }, {}],
    [{ usefulUntil: Infinity }, {}],
    [{}, { optedIn: 'false' }],
    [{}, { quietUntil: NaN }],
    [{}, { interestSendsToday: -1 }],
  ]) {
    const row = { event: { ...event, ...changes }, user: { ...user, ...prefs }, expected }
    assert.equal(checkDecision(row, expected).critical, true)
  }
})
