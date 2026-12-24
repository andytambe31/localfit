/* Tests for the rolling Push/Pull/Legs rotation + completion-gated advancement
 * (src/train.js decideDayType / buildSession). Run with: npm test.
 * Verifies the model the Today screen uses: next = least-recently-trained PPL,
 * advancing ONLY when a workout is completed, so a skipped day stays queued.
 */
import { decideDayType, buildSession } from '../src/train.js'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  FAIL:', m) } }

// A profile on the program (nutrition side on) — day selection should still be
// rolling PPL, four days a week.
const profile = () => ({ name: 'T', program: {}, gymTargetPerWeek: 4 })
// A completed lift day, or an in-progress one (status 'active' = NOT completed).
const done = (dayType) => ({ workout: { did: true, session: { dayType, status: 'done', exercises: [] } } })
const active = (dayType) => ({ workout: { did: false, session: { dayType, status: 'active', exercises: [] } } })
const state = (days) => ({ profile: profile(), days, weightLog: [], bodyFatLog: [], activity: [] })

// 1. No history → the rotation opens with Push.
ok(decideDayType(state({}), '2026-12-01').dayType === 'push', '1 empty history opens with push')

// 2. After completing Push, the next session is Pull.
let s = state({ '2026-12-01': done('push') })
ok(decideDayType(s, '2026-12-02').dayType === 'pull', '2 after push → pull')

// 3. A SKIPPED calendar day leaves the next session queued (still Pull), because
//    nothing was completed on the skipped day.
ok(decideDayType(s, '2026-12-03').dayType === 'pull', '3 skipped day keeps pull queued')
ok(decideDayType(s, '2026-12-05').dayType === 'pull', '3b still pull days later — no completion, no advance')

// 4. An in-progress (active, not done) session does NOT advance the rotation.
let sActive = state({ '2026-12-01': done('push'), '2026-12-02': active('pull') })
ok(decideDayType(sActive, '2026-12-03').dayType === 'pull', '4 active (uncompleted) pull does not advance → still pull')

// 5. Completing each day rolls the cycle: push→pull→legs→push.
ok(decideDayType(state({ '2026-12-01': done('push'), '2026-12-02': done('pull') }), '2026-12-03').dayType === 'legs', '5 push+pull → legs')
ok(decideDayType(state({ '2026-11-30': done('push'), '2026-12-01': done('pull'), '2026-12-02': done('legs') }), '2026-12-03').dayType === 'push', '5b full rotation rolls back to push')

// 6. A neglected day jumps the queue (least-recently-trained wins), self-correcting.
//    Trained push (recent), pull (recent), legs long ago → legs is next.
let sNeglect = state({ '2026-11-10': done('legs'), '2026-12-01': done('push'), '2026-12-02': done('pull') })
ok(decideDayType(sNeglect, '2026-12-03').dayType === 'legs', '6 long-neglected legs jumps the queue')

// 7. Four completed sessions in the week → recovery recommended (4-day target).
let sFour = state({ '2026-11-30': done('push'), '2026-12-01': done('pull'), '2026-12-02': done('legs'), '2026-12-03': done('push') })
ok(decideDayType(sFour, '2026-12-04').rest === true, '7 four sessions this week → rest recommended')

// 8. buildSession builds a real PPL session (not a weekday Upper/Lower template):
//    a day-type in the split, with exercises, not yet done.
let sess = buildSession(state({ '2026-12-01': done('push') }), '2026-12-02')
ok(['push', 'pull', 'legs'].includes(sess.dayType), '8 buildSession yields a PPL day-type')
ok(sess.dayType === 'pull' && Array.isArray(sess.exercises) && sess.exercises.length > 0, '8b pull session built with exercises')
ok(sess.status !== 'done', '8c freshly built session is not marked done')

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
