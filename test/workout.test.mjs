/* Tests for the set-level workout execution helpers (src/workout.js).
 * Run with: npm test  (bundles with esbuild, then runs on node).
 * Covers: start/complete sets, auto-complete, resume, edit, duplicate guard,
 * immutability of prior sessions, progress, and workout/exercise summaries.
 */
import {
  completeSet, editSet, clearSet, exerciseComplete, nextIncompleteSet,
  sessionProgress, resumeExerciseIndex, exerciseSummary, workoutSummary, setFeedback,
} from '../src/workout.js'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  FAIL:', m) } }

// A small 2-exercise session, each 3 working sets, nothing logged yet.
const freshSession = () => ({
  status: 'active',
  exercises: [
    { id: 'db_curl', name: 'Incline DB Curl', role: 'isolation', db: true, inc: 5,
      target: { weight: 20, reps: 8, sets: 3, repLow: 8, repHigh: 12 }, repLow: 8, repHigh: 12,
      sets: [{ weight: 20, reps: null, done: false }, { weight: 20, reps: null, done: false }, { weight: 20, reps: null, done: false }] },
    { id: 'pushdown', name: 'Triceps Pushdown', role: 'isolation', inc: 5,
      target: { weight: 50, reps: 8, sets: 3, repLow: 8, repHigh: 12 }, repLow: 8, repHigh: 12,
      sets: [{ weight: 50, reps: null, done: false }, { weight: 50, reps: null, done: false }, { weight: 50, reps: null, done: false }] },
  ],
})

// 1. Complete one set -> that set is done, the rest are not, exercise not complete.
let s = completeSet(freshSession(), 0, 0, { weight: 20, reps: 10, rir: 2 })
ok(s.exercises[0].sets[0].done === true && s.exercises[0].sets[0].reps === 10, '1 set records reps + done')
ok(!exerciseComplete(s.exercises[0]), '1b exercise not complete after one set')
ok(nextIncompleteSet(s.exercises[0]) === 1, '1c next incomplete set advances to index 1')

// 2. Immutability: the original session is untouched.
let orig = freshSession()
completeSet(orig, 0, 0, { weight: 20, reps: 10, rir: 2 })
ok(orig.exercises[0].sets[0].done === false, '2 original session not mutated')

// 3. Complete all sets of an exercise -> it auto-completes.
s = freshSession()
s = completeSet(s, 0, 0, { weight: 20, reps: 12, rir: 1 })
s = completeSet(s, 0, 1, { weight: 20, reps: 11, rir: 1 })
s = completeSet(s, 0, 2, { weight: 20, reps: 10, rir: 1 })
ok(exerciseComplete(s.exercises[0]), '3 exercise auto-completes when all sets done')
ok(nextIncompleteSet(s.exercises[0]) === -1, '3b no next set when complete')

// 4. Duplicate submission guard: re-logging identical values is a no-op (same ref).
let s1 = completeSet(freshSession(), 0, 0, { weight: 20, reps: 10, rir: 2 })
let s2 = completeSet(s1, 0, 0, { weight: 20, reps: 10, rir: 2 })
ok(s1 === s2, '4 identical re-log returns same reference (no double-log)')

// 5. Edit a recorded set -> values change, still immutable.
let e = editSet(s1, 0, 0, { reps: 8, rir: 0 })
ok(e.exercises[0].sets[0].reps === 8 && e.exercises[0].sets[0].rir === 0, '5 edit updates reps/rir')
ok(s1.exercises[0].sets[0].reps === 10, '5b edit did not mutate prior session')

// 6. Resume index: first exercise with an unfinished set.
s = freshSession()
s = completeSet(s, 0, 0, { weight: 20, reps: 12, rir: 1 })
s = completeSet(s, 0, 1, { weight: 20, reps: 12, rir: 1 })
s = completeSet(s, 0, 2, { weight: 20, reps: 12, rir: 1 })
ok(resumeExerciseIndex(s) === 1, '6 resume jumps to the first unfinished exercise')

// 7. Progress counts.
let p = sessionProgress(s)
ok(p.exercisesDone === 1 && p.exercisesTotal === 2 && p.setsDone === 3 && p.setsTotal === 6, '7 progress tallies sets + exercises')

// 8. Clear a set re-opens the exercise.
let cl = clearSet(s, 0, 2)
ok(!exerciseComplete(cl.exercises[0]) && nextIncompleteSet(cl.exercises[0]) === 2, '8 clearing a set re-opens it')

// 9. Exercise summary: all top reps at target RIR -> ready to increase.
s = freshSession()
s = completeSet(s, 0, 0, { weight: 20, reps: 12, rir: 1 })
s = completeSet(s, 0, 1, { weight: 20, reps: 12, rir: 2 })
s = completeSet(s, 0, 2, { weight: 20, reps: 12, rir: 1 })
let sum = exerciseSummary(s.exercises[0])
ok(sum.action === 'increase' && sum.nextWeight === 25, '9 exercise summary recommends an increase')
ok(sum.volume === 20 * 12 * 3, '9b exercise volume = sum(weight x reps)')

// 10. Workout summary rollup: totals + bucketed recommendations.
s = completeSet(s, 1, 0, { weight: 50, reps: 9, rir: 1 })
s = completeSet(s, 1, 1, { weight: 50, reps: 9, rir: 1 })
s = completeSet(s, 1, 2, { weight: 50, reps: 8, rir: 1 })
let ws = workoutSummary(s)
ok(ws.exercisesCompleted === 2 && ws.totalSets === 6, '10 workout summary counts exercises + sets')
ok(ws.totalVolume === (20 * 36) + (50 * 26), '10b total volume across exercises')
ok(ws.increases.length === 1 && ws.holds.length === 1, '10c recommendations bucketed')

// 11. PRs require supporting history; none claimed without it.
let noHist = workoutSummary(s)
ok(noHist.prs.length === 0, '11 no PRs without a history function')
let withHist = workoutSummary(s, (id) => (id === 'pushdown' ? { weight: 45 } : null))
ok(withHist.prs.length === 1 && withHist.prs[0].id === 'pushdown' && withHist.prs[0].weight === 50, '11b PR only where today beat recorded history')

// 12. Partial set (weight only, no reps) is not marked done.
let partial = completeSet(freshSession(), 0, 0, { weight: 25 })
ok(partial.exercises[0].sets[0].weight === 25 && partial.exercises[0].sets[0].done === false, '12 weight-only set not marked done')

// 13. Per-set feedback reads the exercise's RIR band.
ok(setFeedback(freshSession().exercises[0], 2).tier === 'within', '13 feedback within band')
ok(setFeedback(freshSession().exercises[0], 4).tier === 'tooEasy', '13b feedback above band')

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
