/* Tests for the metabolism calibrator (src/metabolism.js). Run with: npm test.
 * Verifies the energy-balance measurement, the completeness fix, the honest
 * ± band + flags, and the pre-move cutoff.
 */
import { regress, completeKcal, maintenanceOverWindow, bestWindow, measuredMetabolism, calibrationPatch } from '../src/metabolism.js'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  FAIL:', m) } }
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} (got ${a}, want ~${b}±${tol})`)

const addDaysUTC = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d)); dt.setUTCDate(dt.getUTCDate() + n)
  return dt.toISOString().slice(0, 10)
}
// Synthetic history: linear weight trend + fully-logged calorie days.
function mkState({ startDate = '2026-06-01', nDays = 42, kg0 = 90, slopePerDay = -0.5 / 7, kcal = 2000, profile = {}, partialEvery = 0, kgJitter = 0, kcalJitter = 0 } = {}) {
  const weightLog = [], days = {}
  for (let i = 0; i < nDays; i++) {
    const date = addDaysUTC(startDate, i)
    const jW = kgJitter ? Math.sin(i * 1.7) * kgJitter : 0        // deterministic noise
    const jC = kcalJitter ? Math.round(Math.cos(i * 2.3) * kcalJitter) : 0
    weightLog.push({ date, kg: Math.round((kg0 + slopePerDay * i + jW) * 100) / 100 })
    const partial = partialEvery && i % partialEvery === 0
    days[date] = partial ? { food: [{ kcal: 95 }], dietClosed: false } : { food: [{ kcal: kcal + jC }], dietClosed: true }
  }
  return { weightLog, bodyFatLog: [], days, profile: { height: 170, age: 30, sex: 'male', ...profile } }
}

// 1. regress recovers a known line.
let r = regress([0, 1, 2, 3], [10, 9, 8, 7])
near(r.slope, -1, 1e-9, '1 slope of a clean line')
near(r.r2, 1, 1e-9, '1 R² of a clean line')
near(r.seSlope, 0, 1e-9, '1 SE of a perfect fit is ~0')

// 2. The core measurement: eat 2000/day, lose 0.5 kg/wk → maintenance ≈ 2550.
//    (deficit = 0.5/7 kg/day × 7700 ≈ 550 kcal/day; 2000 + 550 = 2550.)
const base = mkState({})
const m = measuredMetabolism(base)
ok(m.ok, '2 measurement succeeds on a clean 42-day window')
near(m.maintenance, 2550, 10, '2 maintenance back-calculated')
near(m.lossPerWeek, -0.5, 0.05, '2 weekly loss recovered')
ok(m.band >= 0 && m.band < 400, '2 band is a sane non-negative number')
ok(m.low <= m.maintenance && m.high >= m.maintenance, '2 band brackets the estimate')
ok(m.impliedActivity > 1 && m.impliedActivity < 2, '2 implied activity multiplier is plausible')
ok(!m.underReport, '2 honest logging is not flagged as under-reporting')

// 2b. Noise widens the band: real weigh-in + intake scatter → non-zero ±, and
//     the estimate stays close to truth despite the noise.
const noisy = measuredMetabolism(mkState({ kgJitter: 0.4, kcalJitter: 250 }))
ok(noisy.ok && noisy.band > 0, '2b noisy data yields a positive ± band')
ok(noisy.band > m.band, '2b noisier data has a wider band than clean data')
near(noisy.maintenance, 2550, 180, '2b estimate stays near truth under noise')

// 3. Completeness: single-item days (95 kcal, not Closed) must be EXCLUDED so
//    they don't fake a slow metabolism. Every 4th day is partial.
ok(completeKcal({ food: [{ kcal: 95 }], dietClosed: false }) === null, '3 partial day excluded')
ok(completeKcal({ food: [{ kcal: 2100 }], dietClosed: true }) === 2100, '3 closed day counts')
ok(completeKcal({ food: [{ kcal: 900 }], dietClosed: false }) === 900, '3 big day counts even if not closed')
const mp = measuredMetabolism(mkState({ partialEvery: 4 }))
ok(mp.ok, '3 still measures with partial days present')
ok(mp.avgCal === 2000, '3 avg calories ignores the 95-kcal partial days (not dragged down)')
near(mp.maintenance, 2550, 12, '3 maintenance unaffected by excluded partials')

// 4. Under-reporting: 1400 kcal/day with STABLE weight implies maintenance below
//    BMR — physiologically impossible → flagged.
const under = measuredMetabolism(mkState({ slopePerDay: 0, kcal: 1400 }))
ok(under.ok && under.underReport, '4 implausibly low maintenance flags under-reporting')
ok(under.impliedActivity < 1, '4 implied activity below 1 is the tell')

// 5. Not enough data → ok:false, never a fabricated number.
const thin = measuredMetabolism(mkState({ nDays: 5 }))
ok(!thin.ok && thin.reason === 'not-enough-data', '5 too few weigh-ins refuses to guess')

// 6. Pre-move cutoff: data runs into September; before='2026-08-01' must pick a
//    window that ENDS before the move.
const long = mkState({ startDate: '2026-06-01', nDays: 70 }) // into mid-August
const cut = measuredMetabolism(long, { before: '2026-08-01' })
ok(cut.ok, '6 measures within the pre-move window')
ok(cut.window.end < '2026-08-01', `6 chosen window ends before the cutoff (got ${cut.window.end})`)

// 7. bestWindow honors minimums and returns the densest stretch.
const bw = bestWindow(base)
ok(bw && bw.weighIns >= 8 && bw.calDays >= 7, '7 bestWindow clears the minimums')

// 8. calibrationPatch writes profile.activity so the calorie engine inherits it.
const patch = calibrationPatch(m, '2026-12-26')
ok(patch && patch.activity === m.impliedActivity, '8 patch sets activity to the measured multiplier')
ok(patch.measuredMaintenance === m.maintenance && patch.measuredAt === '2026-12-26', '8 patch records what/when')
ok(calibrationPatch({ ok: false }, '2026-12-26') === null, '8 no patch from a failed read')

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
