/* ---------- metabolism calibration (pure) -----------------------------------
 * Measure true maintenance (TDEE) from real history by the energy-balance law:
 *
 *     TDEE = average_daily_calories  −  weight_slope(kg/day) × 7700
 *
 * (1 kg of body mass ≈ 7700 kcal; a negative slope — losing — ADDS the implied
 * deficit back to intake to recover maintenance.) This is a *measurement*, not a
 * formula: given enough honestly-logged days it reflects the owner's actual
 * metabolism + activity, including whatever the Mifflin/Katch formulas miss.
 *
 * Two deliberate accuracy choices over the old `diet.js observedTDEE`:
 *   1. COMPLETENESS. Only days that were actually fully logged count toward the
 *      calorie average (diet "Closed", or kcal above a whole-day floor). A day
 *      with a single logged apple must not drag the mean down and fake a slow
 *      metabolism — that was the real bug.
 *   2. A WINDOW, not just "latest 28 days". The owner stopped logging reliably
 *      after moving (Aug 2026), so the useful signal is historical. `bestWindow`
 *      finds the densest consistent-logging stretch (optionally before a cutoff),
 *      so sparse recent data never poisons the estimate.
 *
 * Everything is derived on-device from weightLog + days[].food; nothing here
 * writes state. The UI locks a result in by writing profile.activity (so the
 * whole calorie engine inherits the personalized number) + profile.measured*.
 * -------------------------------------------------------------------------- */
import { dayTotals } from './diet'

const MS_DAY = 86400000
const KCAL_PER_KG = 7700
const D = (iso) => new Date(iso + 'T00:00:00')
const isoOf = (d) => {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
  return z.toISOString().slice(0, 10)
}

// Minimums for a trustworthy read. Below these, return null rather than guess.
export const MIN_WEIGHINS = 8
export const MIN_CAL_DAYS = 7
export const MIN_SPAN_DAYS = 14
// A day with no "Closed" flag still counts if it cleared this much — a plausible
// whole day of eating, so partial single-item days are excluded.
export const FULL_DAY_FLOOR = 800

// Calories for a day ONLY if it looks fully logged, else null (excluded).
export function completeKcal(day) {
  if (!day) return null
  const { kcal } = dayTotals(day)
  if (kcal <= 0) return null
  if (day.dietClosed) return kcal
  return kcal >= FULL_DAY_FLOOR ? kcal : null
}

// Ordinary least squares of kg over day-offsets. Returns slope (kg/day), R², and
// the standard error of the slope (drives the honest ± band). n>=3.
export function regress(xs, ys) {
  const n = xs.length
  const mx = xs.reduce((a, b) => a + b, 0) / n
  const my = ys.reduce((a, b) => a + b, 0) / n
  let Sxx = 0, Sxy = 0, Syy = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my
    Sxx += dx * dx; Sxy += dx * dy; Syy += dy * dy
  }
  if (Sxx === 0) return { slope: 0, r2: 0, seSlope: Infinity, n }
  const slope = Sxy / Sxx
  const r2 = Syy === 0 ? 1 : Math.max(0, Math.min(1, (Sxy * Sxy) / (Sxx * Syy)))
  // residual variance → SE of slope (n-2 dof); clamp tiny negatives from rounding.
  const sse = Math.max(0, Syy - slope * Sxy)
  const s2 = n > 2 ? sse / (n - 2) : 0
  const seSlope = Math.sqrt(s2 / Sxx)
  return { slope, r2, seSlope, n }
}

// Maintenance over an explicit [startIso, endIso] window (inclusive), or null if
// the window doesn't clear the minimums.
export function maintenanceOverWindow(state, startIso, endIso) {
  const start = D(startIso), end = D(endIso)
  if (end <= start) return null
  const wl = [...(state.weightLog || [])]
    .filter((w) => { const d = D(w.date); return d >= start && d <= end })
    .sort((a, b) => a.date.localeCompare(b.date))
  if (wl.length < MIN_WEIGHINS) return null
  const spanDays = (D(wl.at(-1).date) - D(wl[0].date)) / MS_DAY
  if (spanDays < MIN_SPAN_DAYS) return null

  const t0 = D(wl[0].date).getTime()
  const xs = wl.map((w) => (D(w.date).getTime() - t0) / MS_DAY)
  const ys = wl.map((w) => w.kg)
  const reg = regress(xs, ys)

  const days = state.days || {}
  const kcals = []
  for (const dt of Object.keys(days)) {
    const d = D(dt); if (d < start || d > end) continue
    const k = completeKcal(days[dt])
    if (k != null) kcals.push(k)
  }
  if (kcals.length < MIN_CAL_DAYS) return null
  const avgCal = kcals.reduce((a, b) => a + b, 0) / kcals.length
  // intake sampling error: SD of daily intake / sqrt(n)
  const calMean = avgCal
  const calVar = kcals.reduce((a, b) => a + (b - calMean) ** 2, 0) / Math.max(1, kcals.length - 1)
  const calSE = Math.sqrt(calVar / kcals.length)

  const value = Math.round(avgCal - reg.slope * KCAL_PER_KG)
  // Combined ± band: slope uncertainty (in kcal/day) ⊕ intake sampling error.
  const slopeKcalSE = Number.isFinite(reg.seSlope) ? reg.seSlope * KCAL_PER_KG : 400
  const band = Math.round(Math.sqrt(slopeKcalSE ** 2 + calSE ** 2))
  const meanKg = ys.reduce((a, b) => a + b, 0) / ys.length

  return {
    value, avgCal: Math.round(avgCal), band,
    slopePerDay: reg.slope, lossPerWeek: Math.round(reg.slope * 7 * 100) / 100, r2: reg.r2,
    weighIns: wl.length, calDays: kcals.length, spanDays: Math.round(spanDays),
    meanKg: Math.round(meanKg * 10) / 10, startIso, endIso,
  }
}

// Scan for the best calibration window: for each weigh-in (optionally before a
// cutoff) try a trailing window and keep the one with the most data + tightest
// fit. Trying a couple of widths lets a longer clean stretch win.
export function bestWindow(state, { before, widths = [28, 42, 56] } = {}) {
  const wl = [...(state.weightLog || [])].sort((a, b) => a.date.localeCompare(b.date))
  const cutoff = before ? D(before) : null
  let best = null, bestScore = -Infinity
  for (const w of wl) {
    const end = D(w.date)
    if (cutoff && end >= cutoff) continue
    for (const width of widths) {
      const start = new Date(end); start.setDate(start.getDate() - width)
      const r = maintenanceOverWindow(state, isoOf(start), w.date)
      if (!r) continue
      // density dominates; R² breaks ties; a tiny span bonus prefers real spread.
      const score = Math.min(r.weighIns, r.calDays) * 2 + r.r2 + r.spanDays / 100
      if (score > bestScore) { bestScore = score; best = r }
    }
  }
  return best
}

// Formula BMR at a given body state (Katch-McArdle when body fat is known, else
// Mifflin-St Jeor) — the reference the measurement is compared against.
export function formulaBMR({ kg, bf, height = 170, age = 30, sex }) {
  if (kg == null) return null
  if (bf != null) return 370 + 21.6 * (kg * (1 - bf / 100))
  return 10 * kg + 6.25 * height - 5 * age + (sex === 'female' ? -161 : 5)
}

const nearestBf = (state, endIso) => {
  const bl = [...(state.bodyFatLog || [])].sort((a, b) => a.date.localeCompare(b.date))
  if (!bl.length) return null
  const end = D(endIso)
  let best = bl[0]
  for (const b of bl) if (Math.abs(D(b.date) - end) < Math.abs(D(best.date) - end)) best = b
  return best.pct
}

// The full read for the Metabolism view. { ok:false, reason } when there isn't
// enough honest data to measure anything.
export function measuredMetabolism(state, { before } = {}) {
  const win = bestWindow(state, { before })
  if (!win) return { ok: false, reason: 'not-enough-data' }
  const prof = state.profile || {}
  const bf = nearestBf(state, win.endIso)
  const bmr = formulaBMR({ kg: win.meanKg, bf, height: prof.height, age: prof.age, sex: prof.sex })
  const bmrR = bmr != null ? Math.round(bmr) : null
  const impliedActivity = bmrR ? Math.round((win.value / bmrR) * 100) / 100 : null

  // Under-reporting guard. Maintenance below BMR×1.15 is near-impossible for a
  // living, moving person — it almost always means logged intake ran low.
  const underReport = bmrR != null && win.value < bmrR * 1.15
  // Implausibly high activity (>2.2) usually means over-logged intake or a water
  // whoosh in the trend.
  const overState = impliedActivity != null && impliedActivity > 2.2

  const confidence =
    win.weighIns >= 16 && win.calDays >= 18 && win.r2 >= 0.4 ? 'high'
      : win.weighIns >= 10 && win.calDays >= 10 ? 'medium'
        : 'low'

  return {
    ok: true,
    maintenance: win.value, low: win.value - win.band, high: win.value + win.band, band: win.band,
    bmr: bmrR, impliedActivity, avgCal: win.avgCal, lossPerWeek: win.lossPerWeek,
    kg: win.meanKg, bf: bf != null ? Math.round(bf * 10) / 10 : null,
    window: { start: win.startIso, end: win.endIso, weighIns: win.weighIns, calDays: win.calDays, spanDays: win.spanDays, r2: Math.round(win.r2 * 100) / 100 },
    confidence, underReport, overState,
  }
}

// Profile patch to lock a measurement in. Writes profile.activity so the whole
// calorie engine (diet.js tdee → calorieTarget) inherits the personalized
// multiplier, plus a record of what was measured and when.
export function calibrationPatch(result, todayIso) {
  if (!result?.ok || result.impliedActivity == null) return null
  return {
    activity: result.impliedActivity,
    measuredMaintenance: result.maintenance,
    measuredActivity: result.impliedActivity,
    measuredAt: todayIso,
    measuredWindow: result.window,
  }
}
