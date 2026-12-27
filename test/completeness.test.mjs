/* Tests for the day-completeness engine (src/completeness.js). Run with: npm test.
 * Verifies dimension presence detection, adaptive tracked-dimension learning,
 * per-day classification, whole-history scan, custom rule overrides, the
 * non-destructive marking migration + empty-day pruning, and purity/safety.
 */
import {
  DIMENSION_KEYS, DEFAULT_CORE, resolveRules, dayPresence, isEmptyDay,
  dimensionCoverage, trackedDimensions, dayCompleteness, scanDays,
  applyCompleteness, markerFor, labelFor,
} from '../src/completeness.js'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  FAIL:', m) } }
const eq = (a, b, m) => ok(a === b, `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`)
const same = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`)

// ---- 1. presence detection per dimension --------------------------------
const stW = { weightLog: [{ date: '2026-12-01', kg: 80 }] }
same(dayPresence({ food: [{ kcal: 500 }] }, '2026-12-01', {}).includes('food'), true, 'food present via entries')
same(dayPresence({ dietClosed: true }, '2026-12-01', {}).includes('food'), true, 'food present via dietClosed')
eq(dayPresence({ workout: { session: { status: 'done' } } }, '2026-12-01', {}).includes('workout'), true, 'workout present via done session')
eq(dayPresence({ workout: { skip: { reason: 'x' } } }, '2026-12-01', {}).includes('workout'), true, 'a logged skip counts as workout answered')
eq(dayPresence({ cardio: { minutes: 30 } }, '2026-12-01', {}).includes('cardio'), true, 'cardio present via minutes')
eq(dayPresence({ cardio: { minutes: 0, done: false } }, '2026-12-01', {}).includes('cardio'), false, 'zero cardio not present')
eq(dayPresence({}, '2026-12-01', stW).includes('weight'), true, 'weigh-in present from weightLog by date')
eq(dayPresence({}, '2026-12-02', stW).includes('weight'), false, 'no weigh-in on other dates')
eq(dayPresence({ sleep: { minutes: 420 } }, '2026-12-01', {}).includes('sleep'), true, 'sleep present')
eq(dayPresence({ routines: { skincareAM: true } }, '2026-12-01', {}).includes('skincare'), true, 'skincare present via routines')
eq(dayPresence({ water: 3 }, '2026-12-01', {}).includes('water'), true, 'water present')
eq(dayPresence({ steps: 8000 }, '2026-12-01', {}).includes('steps'), true, 'steps present')

// ---- 2. empty day --------------------------------------------------------
eq(isEmptyDay({}, '2026-12-01', {}), true, 'blank day is empty')
eq(isEmptyDay({ _ts: 123, meals: { lunch: 'on' } }, '2026-12-01', {}), true, 'planning-only day (no logged dims) is empty')
eq(isEmptyDay({ water: 1 }, '2026-12-01', {}), false, 'a single logged dim is not empty')

// Build a history: 20 days, food+workout always, cardio ~half, water rarely.
function mkHistory() {
  const days = {}
  for (let i = 1; i <= 20; i++) {
    const iso = `2026-11-${String(i).padStart(2, '0')}`
    const d = { food: [{ kcal: 600, protein: 40 }], workout: { did: true } }
    if (i % 2 === 0) d.cardio = { minutes: 25, done: true } // 10/20 = 50%
    if (i === 3) d.water = 8 // 1/20 = 5%
    days[iso] = d
  }
  return { days, weightLog: [] }
}

// ---- 3. coverage + adaptive tracked dims ---------------------------------
const hist = mkHistory()
const cov = dimensionCoverage(hist)
eq(cov.nonEmptyDays, 20, 'all 20 days are non-empty')
eq(cov.coverage.food, 1, 'food coverage 100%')
eq(cov.coverage.workout, 1, 'workout coverage 100%')
eq(cov.coverage.cardio, 0.5, 'cardio coverage 50%')
eq(cov.coverage.water < 0.1, true, 'water coverage low (~5%)')

const tracked = trackedDimensions(hist, {})
same(tracked.includes('food') && tracked.includes('workout') && tracked.includes('cardio'), true, 'learns food/workout/cardio as tracked')
eq(tracked.includes('water'), false, 'rarely-logged water is NOT expected (adaptive)')
eq(tracked.includes('steps'), false, 'never-logged steps not expected')

// too little history ⇒ fall back to core
const tiny = { days: { '2026-11-01': { food: [{ kcal: 500 }] } }, weightLog: [] }
same(trackedDimensions(tiny, {}), DEFAULT_CORE, 'sparse history falls back to default core')

// ---- 4. custom rule overrides -------------------------------------------
const ruled = trackedDimensions(hist, { completenessRules: { require: ['water'], ignore: ['cardio'] } })
eq(ruled.includes('water'), true, 'require forces water into expected')
eq(ruled.includes('cardio'), false, 'ignore removes cardio from expected')
const rr = resolveRules({ completenessRules: { coverage: 2, completeAt: 0 } })
eq(rr.coverage, 0.5, 'invalid coverage falls back to default')
eq(rr.completeAt, 0.8, 'invalid completeAt falls back to default')

// ---- 5. per-day classification ------------------------------------------
// expected = food, workout, cardio
const full = dayCompleteness({ food: [{ kcal: 600 }], workout: { did: true }, cardio: { minutes: 20 } }, '2026-11-02', hist, {}, tracked)
eq(full.status, 'complete', 'all expected present ⇒ complete')
const partial = dayCompleteness({ food: [{ kcal: 600 }] }, '2026-11-02', hist, {}, tracked)
eq(partial.status, 'incomplete', 'only food of 3 expected ⇒ incomplete')
same(partial.missing.sort(), ['cardio', 'workout'], 'incomplete day reports what is missing')
const blank = dayCompleteness({}, '2026-11-02', hist, {}, tracked)
eq(blank.status, 'empty', 'no dims ⇒ empty')
const twoOfThree = dayCompleteness({ food: [{ kcal: 600 }], workout: { did: true } }, '2026-11-02', hist, {}, tracked)
eq(twoOfThree.score > 0.6 && twoOfThree.score < 0.7, true, 'score is present/expected (2/3)')
eq(twoOfThree.status, 'incomplete', '2/3 below 0.8 completeAt ⇒ incomplete')

// ---- 6. whole-history scan ----------------------------------------------
const scanState = {
  days: {
    '2026-11-01': { food: [{ kcal: 600 }], workout: { did: true }, cardio: { minutes: 20 } }, // complete
    '2026-11-02': { food: [{ kcal: 600 }] }, // incomplete
    '2026-11-03': {}, // empty
    '2026-11-04': { workout: { did: true }, cardio: { minutes: 30 } }, // incomplete (no food)
  },
  weightLog: [],
}
const scan = scanDays(scanState, { completenessRules: { require: ['food', 'workout', 'cardio'], ignore: [] } })
eq(scan.total, 4, 'scan counts all 4 days')
eq(scan.tally.complete, 1, 'one complete')
eq(scan.tally.incomplete, 2, 'two incomplete')
eq(scan.tally.empty, 1, 'one empty')
eq(scan.incompleteDays.length, 2, 'incompleteDays listed')
eq(scan.emptyDays[0].date, '2026-11-03', 'emptyDays listed by date')

// ---- 7. migration: mark (non-destructive) --------------------------------
const applied = applyCompleteness(scanState, { completenessRules: { require: ['food', 'workout', 'cardio'] } }, { now: 1000 })
eq(applied.pruned, 0, 'no pruning without pruneEmpty')
eq(Object.keys(applied.state.days).length, 4, 'all days kept when not pruning')
eq(markerFor(applied.state.days['2026-11-02']).status, 'incomplete', 'incomplete day marked')
same([...markerFor(applied.state.days['2026-11-02']).missing].sort(), ['cardio', 'workout'], 'marker records missing dims')
eq(markerFor(applied.state.days['2026-11-01']).status, 'complete', 'complete day marked complete')
eq(applied.state.days['2026-11-02']._ts, 1000, 'changed day bumps _ts for sync')
// original untouched (purity)
eq(scanState.days['2026-11-02']._complete, undefined, 'input state not mutated')

// idempotent: re-running changes nothing new
const again = applyCompleteness(applied.state, { completenessRules: { require: ['food', 'workout', 'cardio'] } }, { now: 2000 })
eq(again.changed, 0, 're-running marks nothing new (idempotent)')
eq(again.state.days['2026-11-02']._ts, 1000, 'unchanged day keeps old _ts (no churn)')

// ---- 8. migration: prune empty ------------------------------------------
const purged = applyCompleteness(scanState, { completenessRules: { require: ['food', 'workout', 'cardio'] } }, { pruneEmpty: true, now: 1000 })
eq(purged.pruned, 1, 'one empty day pruned')
eq(purged.state.days['2026-11-03'], undefined, 'empty day removed')
eq(purged.state.days['2026-11-01'] !== undefined, true, 'non-empty days survive prune')

// ---- 9. safety: prototype pollution guard --------------------------------
const nasty = { days: { '2026-11-01': { food: [{ kcal: 1 }] } }, weightLog: [] }
Object.defineProperty(nasty.days, '__proto__key', { value: { food: [{ kcal: 1 }] }, enumerable: true })
const safeScan = scanDays(nasty, {})
eq(safeScan.total, 1, 'only valid ISO day keys scanned')
eq(labelFor('cardio'), 'Cardio', 'labelFor returns friendly label')
eq(DIMENSION_KEYS.length >= 8, true, 'dimension catalogue present')

console.log(`\ncompleteness.test: ${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
