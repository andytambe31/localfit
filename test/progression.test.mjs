/* Tests for the progressive-overload engine (src/progression.js).
 * Run with: npm test  (bundles with esbuild, then runs on node).
 * Pure engine: covers the double-progression scenarios, RIR handling, missing
 * data / history, equipment increments, and the per-set RIR feedback read.
 */
import { recommendProgression, rirFeedback, incrementFor, prescriptionFor } from '../src/progression.js'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  FAIL:', m) } }

// A standard isolation prescription: 3 x 8–12 at 1–2 RIR, 5 lb jumps.
const RX = { repLow: 8, repHigh: 12, rirMin: 1, rirMax: 2, inc: 5 }
const set = (weight, reps, rir = null) => ({ weight, reps, rir })

// 1. No history -> insufficient, invents no weight.
let r = recommendProgression([], RX)
ok(r.action === 'insufficient' && r.weight === null, '1 no history -> insufficient, no invented weight')

// 2. Below the minimum on the first (fresh) set -> reduce the load.
r = recommendProgression([set(50, 6, 0), set(50, 5, 0), set(50, 5, 0)], RX)
ok(r.action === 'reduce' && r.weight === 45, '2 first set below min -> reduce one increment')

// 3. In range, not topped -> maintain, climb reps toward the top.
r = recommendProgression([set(40, 9, 2), set(40, 9, 1), set(40, 8, 1)], RX)
ok(r.action === 'maintain' && r.weight === 40 && r.reps === 9, '3 in range -> maintain + climb to minReps+1')

// 4. All sets at the top of the range AND RIR in band -> increase.
r = recommendProgression([set(40, 12, 1), set(40, 12, 2), set(40, 12, 1)], RX)
ok(r.action === 'increase' && r.weight === 45 && r.reps === RX.repLow, '4 all top reps + target RIR -> increase one increment, reset reps')

// 5. One set tops out but the others do not -> never increase on one good set.
r = recommendProgression([set(40, 12, 1), set(40, 10, 1), set(40, 9, 2)], RX)
ok(r.action === 'maintain' && r.weight === 40, '5 only one set topped -> maintain (no premature increase)')

// 6. Topped the range but RIR not logged -> do NOT assume target met; hold + ask.
r = recommendProgression([set(40, 12), set(40, 12), set(40, 12)], RX)
ok(r.action === 'maintain' && r.reps === RX.repHigh && /reps-in-reserve/i.test(r.message), '6 top reps, missing RIR -> maintain, prompt to log RIR')

// 7. Later set dips below min (fatigue) but first set fine -> maintain, not reduce.
r = recommendProgression([set(40, 11, 1), set(40, 9, 0), set(40, 7, 0)], RX)
ok(r.action === 'maintain' && r.weight === 40, '7 fatigue on a later set -> maintain, not reduce')

// 8. Multi-set differing performance all within range -> climb the weakest set.
r = recommendProgression([set(30, 11, 2), set(30, 10, 1), set(30, 12, 1)], RX)
ok(r.action === 'maintain' && r.reps === 11, '8 differing reps -> goal = weakest + 1')

// 9. Increment respected: a 10 lb-jump prescription steps by 10, not 5.
r = recommendProgression([set(100, 12, 1), set(100, 12, 1), set(100, 12, 2)], { ...RX, inc: 10 })
ok(r.action === 'increase' && r.weight === 110, '9 custom increment -> +10')

// 10. Reduce rounds to the increment (odd top weight eases to a clean step).
r = recommendProgression([set(42, 6, 1)], { ...RX, inc: 5 })
ok(r.action === 'reduce' && r.weight % 5 === 0 && r.weight < 42, '10 reduce rounds down to the increment')

// 11. Bodyweight: progress reps first, then add load; never invents a barbell weight.
r = recommendProgression([set(0, 12, 1), set(0, 12, 1), set(0, 12, 2)], { ...RX, bodyweight: true })
ok(r.action === 'increase' && r.weight === 5, '11 bodyweight topped -> add smallest load')
r = recommendProgression([set(0, 8, 2), set(0, 7, 1)], { ...RX, bodyweight: true })
ok(r.action === 'maintain' && r.weight === 0, '11b bodyweight mid-range -> maintain at bodyweight')

// 12. Ramped sets: anchor on the top (working) load, ignore lighter feeder sets.
r = recommendProgression([set(20, 15, 3), set(30, 12, 1), set(30, 12, 1)], RX)
ok(r.action === 'increase' && r.weight === 35, '12 ramped sets -> anchor on top load, both top sets topped')

// 13. Zero RIR (true failure) at top reps still counts as logged effort -> increase.
r = recommendProgression([set(40, 12, 0), set(40, 12, 0), set(40, 12, 0)], RX)
ok(r.action === 'increase', '13 topped at 0 RIR -> increase (reps criterion met, effort logged)')

// 14. incrementFor: dumbbell and explicit overrides.
ok(incrementFor({ db: true }) === 5, '14 dumbbell default increment 5')
ok(incrementFor({ inc: 2.5 }) === 2.5, '14b explicit increment wins')
ok(incrementFor({ machine: true }) === 5, '14c machine default increment')

// 15. prescriptionFor: role-based rest defaults, per-exercise overrides.
let p = prescriptionFor({ role: 'compound', repLow: 5, repHigh: 8 })
ok(p.restSec === 150 && p.repLow === 5, '15 compound rest default 150s, reads reps')
p = prescriptionFor({ role: 'isolation' })
ok(p.restSec === 105, '15b isolation rest default 105s')
p = prescriptionFor({ role: 'compound', prescription: { restSec: 200, rirMin: 2, rirMax: 3 } })
ok(p.restSec === 200 && p.rirMin === 2 && p.rirMax === 3, '15c prescription block overrides')

// 16. RIR feedback tiers.
ok(rirFeedback(2, RX).tier === 'within', '16 RIR in band -> within')
ok(rirFeedback(4, RX).tier === 'tooEasy', '16b RIR above band -> tooEasy')
ok(rirFeedback(0, RX).tier === 'tooHard', '16c RIR below band -> tooHard')
ok(rirFeedback(null, RX) === null, '16d missing RIR -> no feedback')

// 17. Warm-up-ish stray light set does not drag the anchor off the working load.
r = recommendProgression([set(10, 20, 4), set(45, 8, 1), set(45, 8, 1)], RX)
ok(r.action === 'maintain' && r.weight === 45, '17 light high-rep feeder ignored; working load anchors')

// 18. Single prescribed set that tops out with RIR in band -> increase.
r = recommendProgression([set(25, 12, 1)], RX)
ok(r.action === 'increase' && r.weight === 30, '18 single set topped at target RIR -> increase')

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
