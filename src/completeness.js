// completeness.js — a data-driven model of what counts as a "usable" day.
//
// The app logs many dimensions per day (food, workout, cardio, sleep, weigh-in,
// skincare, water, steps), but not every day carries all of them, and the owner
// doesn't track every dimension. Trends and the metabolism engine quietly assume
// a day is usable, which skews results when a day is half-logged.
//
// This module gives the app explicit context:
//   1) which dimensions the owner ACTUALLY tracks (learned from their own data),
//   2) per-day: is it complete / incomplete / empty, and WHAT is missing,
//   3) a non-destructive migration that marks every day (never deletes, unless
//      explicitly asked to prune truly-empty days).
//
// Pure + dependency-free so it's trivially testable and safe to run over the
// whole history. Rules are customizable via profile.completenessRules.

// ---- Dimension catalogue -------------------------------------------------
// present(day, dateIso, state) → true when the owner logged that dimension that
// day. A "skip" (deliberately marked not-doing) counts as logged — the day has
// an answer for that dimension, which is the point.
export const DIMENSIONS = [
  { key: 'food', label: 'Food', present: (d) => (Array.isArray(d.food) && d.food.length > 0) || !!d.dietClosed },
  { key: 'workout', label: 'Workout', present: (d) => d.workout?.session?.status === 'done' || !!d.workout?.did || !!d.workout?.skip },
  { key: 'cardio', label: 'Cardio', present: (d) => !!d.cardio?.done || num(d.cardio?.minutes) > 0 },
  { key: 'weight', label: 'Weigh-in', present: (d, iso, state) => hasWeightOn(state, iso) },
  { key: 'sleep', label: 'Sleep', present: (d) => num(d.sleep?.minutes) > 0 },
  { key: 'skincare', label: 'Skincare', present: (d) => !!(d.routines?.skincareAM || d.routines?.skincarePM || d.skincare?.am || d.skincare?.pm) },
  { key: 'water', label: 'Water', present: (d) => num(d.water) > 0 },
  { key: 'steps', label: 'Steps', present: (d) => num(d.steps) > 0 },
]

const DIM_BY_KEY = Object.fromEntries(DIMENSIONS.map((d) => [d.key, d]))
export const DIMENSION_KEYS = DIMENSIONS.map((d) => d.key)

// The fallback "a day is only usable if it has these" set, used when there isn't
// enough history to learn the owner's habits.
export const DEFAULT_CORE = ['food', 'workout']

export const DEFAULT_RULES = {
  require: [],        // dimension keys that ALWAYS count as expected
  ignore: [],         // dimension keys that NEVER count as expected
  coverage: 0.5,      // a dimension is "tracked" at >= this share of non-empty days
  minDays: 8,         // need at least this many non-empty days to learn habits
  completeAt: 0.8,    // day score >= this ⇒ complete, else incomplete
}

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0 }

// Only the owner's own day keys (ISO dates), never inherited prototype junk.
function dayEntries(state) {
  const days = state?.days
  if (!days || typeof days !== 'object') return []
  return Object.keys(days)
    .filter((k) => Object.prototype.hasOwnProperty.call(days, k) && /^\d{4}-\d{2}-\d{2}$/.test(k))
    .sort()
    .map((iso) => [iso, days[iso] || {}])
}

function hasWeightOn(state, iso) {
  const log = state?.weightLog
  if (!Array.isArray(log)) return false
  return log.some((e) => e && e.date === iso && (e.kg != null))
}

export function resolveRules(profile) {
  const r = (profile && profile.completenessRules) || {}
  return {
    require: Array.isArray(r.require) ? r.require.filter((k) => DIM_BY_KEY[k]) : DEFAULT_RULES.require,
    ignore: Array.isArray(r.ignore) ? r.ignore.filter((k) => DIM_BY_KEY[k]) : DEFAULT_RULES.ignore,
    coverage: typeof r.coverage === 'number' && r.coverage >= 0 && r.coverage <= 1 ? r.coverage : DEFAULT_RULES.coverage,
    minDays: Number.isFinite(r.minDays) && r.minDays > 0 ? r.minDays : DEFAULT_RULES.minDays,
    completeAt: typeof r.completeAt === 'number' && r.completeAt > 0 && r.completeAt <= 1 ? r.completeAt : DEFAULT_RULES.completeAt,
  }
}

// Which dimensions are PRESENT on a given day.
export function dayPresence(day, dateIso, state) {
  const d = day || {}
  return DIMENSIONS.filter((dim) => {
    try { return !!dim.present(d, dateIso, state) } catch { return false }
  }).map((dim) => dim.key)
}

export function isEmptyDay(day, dateIso, state) {
  return dayPresence(day, dateIso, state).length === 0
}

// Per-dimension coverage across the owner's non-empty days: how often each is
// logged. This is the raw signal behind "what counts as a complete day for me".
export function dimensionCoverage(state) {
  const entries = dayEntries(state)
  const nonEmpty = entries.filter(([iso, d]) => !isEmptyDay(d, iso, state))
  const counts = Object.fromEntries(DIMENSION_KEYS.map((k) => [k, 0]))
  for (const [iso, d] of nonEmpty) {
    for (const k of dayPresence(d, iso, state)) counts[k]++
  }
  const n = nonEmpty.length
  return {
    nonEmptyDays: n,
    totalDays: entries.length,
    coverage: Object.fromEntries(DIMENSION_KEYS.map((k) => [k, n ? counts[k] / n : 0])),
    counts,
  }
}

// The set of dimensions the app EXPECTS of a complete day — learned from habits,
// then overridden by the owner's explicit require/ignore rules.
export function trackedDimensions(state, profile) {
  const rules = resolveRules(profile)
  const { coverage, nonEmptyDays } = dimensionCoverage(state)
  let learned
  if (nonEmptyDays >= rules.minDays) {
    learned = DIMENSION_KEYS.filter((k) => coverage[k] >= rules.coverage)
    if (!learned.length) learned = [...DEFAULT_CORE]
  } else {
    learned = [...DEFAULT_CORE]
  }
  const set = new Set(learned)
  for (const k of rules.require) set.add(k)
  for (const k of rules.ignore) set.delete(k)
  // Keep catalogue order for stable output.
  return DIMENSION_KEYS.filter((k) => set.has(k))
}

// Classify one day. status: 'empty' | 'incomplete' | 'complete'.
export function dayCompleteness(day, dateIso, state, profile, tracked) {
  const expected = tracked || trackedDimensions(state, profile)
  const rules = resolveRules(profile)
  const present = dayPresence(day, dateIso, state)
  if (present.length === 0) {
    return { status: 'empty', score: 0, present: [], missing: expected.slice(), expected: expected.slice() }
  }
  if (expected.length === 0) {
    return { status: 'complete', score: 1, present, missing: [], expected: [] }
  }
  const presentSet = new Set(present)
  const have = expected.filter((k) => presentSet.has(k))
  const missing = expected.filter((k) => !presentSet.has(k))
  const score = have.length / expected.length
  const status = score >= rules.completeAt ? 'complete' : 'incomplete'
  return { status, score, present, missing, expected: expected.slice() }
}

// Scan the whole history. Returns per-day verdicts + aggregate tallies, plus the
// learned/expected dimensions and their coverage, for the audit UI.
export function scanDays(state, profile) {
  const tracked = trackedDimensions(state, profile)
  const cov = dimensionCoverage(state)
  const entries = dayEntries(state)
  const byDay = {}
  const tally = { complete: 0, incomplete: 0, empty: 0 }
  const incompleteDays = []
  const emptyDays = []
  for (const [iso, d] of entries) {
    const r = dayCompleteness(d, iso, state, profile, tracked)
    byDay[iso] = r
    tally[r.status]++
    if (r.status === 'incomplete') incompleteDays.push({ date: iso, missing: r.missing, score: r.score })
    else if (r.status === 'empty') emptyDays.push({ date: iso })
  }
  return {
    total: entries.length,
    tally,
    tracked,
    coverage: cov.coverage,
    counts: cov.counts,
    nonEmptyDays: cov.nonEmptyDays,
    byDay,
    incompleteDays,
    emptyDays,
  }
}

export function labelFor(key) { return DIM_BY_KEY[key]?.label || key }

// ---- Migration -----------------------------------------------------------
// Non-destructive by default: writes a `_complete` marker onto every day and
// only bumps a day's `_ts` when its status actually changed (idempotent, and
// kind to the sync merge). With { pruneEmpty:true } it also drops days that
// carry no logged dimension at all. Returns { state, changed, pruned, summary }.
export function applyCompleteness(state, profile, opts = {}) {
  const pruneEmpty = !!opts.pruneEmpty
  const now = typeof opts.now === 'number' ? opts.now : Date.now()
  const scan = scanDays(state, profile)
  const nextDays = {}
  let changed = 0
  let pruned = 0
  for (const [iso, d] of dayEntries(state)) {
    const r = scan.byDay[iso]
    if (pruneEmpty && r.status === 'empty') { pruned++; continue }
    const prev = d._complete
    const marker = { status: r.status, missing: r.missing, ts: now }
    const statusChanged = !prev || prev.status !== r.status ||
      JSON.stringify(prev.missing || []) !== JSON.stringify(r.missing)
    if (statusChanged) {
      nextDays[iso] = { ...d, _complete: marker, _ts: now }
      changed++
    } else {
      // Keep the day as-is (don't churn _ts) but refresh the marker ts quietly.
      nextDays[iso] = { ...d, _complete: { ...prev, status: r.status, missing: r.missing } }
    }
  }
  const nextState = { ...state, days: nextDays }
  return { state: nextState, changed, pruned, summary: scan.tally }
}

// Convenience: the current stored marker for a day (or null).
export function markerFor(day) {
  const m = day && day._complete
  return m && typeof m === 'object' ? m : null
}
