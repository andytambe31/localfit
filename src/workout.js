/* workout.js — pure helpers for executing a lifting session set-by-set.
 *
 * No React, no state, no I/O. TrainFlow drives these for the active workout;
 * tests drive them directly. Every mutator returns a NEW session (immutable in,
 * immutable out) so React state updates and undo stay predictable, and a prior
 * (completed) session is never altered by working on today's.
 *
 * Session shape (the parts these touch):
 *   session.exercises[] : { id, name, role, db, bodyweight, repLow, repHigh,
 *                           inc, rir?, prescription?, warmup?, finisher?,
 *                           target:{ weight, reps, sets, ... },
 *                           sets:[ { weight, reps, rir?, done } ] }
 *   session.status      : 'scheduled' | 'active' | 'done'
 */
import { recommendProgression, rirFeedback, prescriptionFor, progressionHeadline } from './progression.js'

const clone = (o) => JSON.parse(JSON.stringify(o))

// Working sets only — warm-up/finisher scaffolding never counts toward
// completion or volume. (Warm-ups live in session.warmup, not exercise.sets, so
// exercise.sets are already working sets; the guard is belt-and-braces.)
export function workingSets(ex) {
  return (ex?.sets || []).filter((s) => s && !s.warmup)
}

// A set is "done" once it carries reps (the completion flag is authoritative,
// but older data set real numbers with done:false, so reps imply done).
export const setDone = (s) => !!s && (s.done === true || (Number.isFinite(s.reps) && s.reps > 0))

// An exercise auto-completes when every working set is done — no separate
// "mark exercise complete" action.
export function exerciseComplete(ex) {
  const w = workingSets(ex)
  return w.length > 0 && w.every(setDone)
}

// The next set to work on (resume point), or -1 if the exercise is finished.
export function nextIncompleteSet(ex) {
  const w = workingSets(ex)
  for (let i = 0; i < w.length; i++) if (!setDone(w[i])) return i
  return -1
}

// Record one set. Immutable: returns a NEW session. Prevents duplicate/no-op
// writes (same values on an already-done set) by returning the same reference,
// so a double-tap can't double-log. Partial fields are allowed (e.g. weight now,
// reps later); `done` flips true only once reps are present.
export function completeSet(session, exIdx, setIdx, patch) {
  const ex = session?.exercises?.[exIdx]
  const set = ex?.sets?.[setIdx]
  if (!set) return session
  const nextVals = {
    weight: patch.weight !== undefined ? patch.weight : set.weight,
    reps: patch.reps !== undefined ? patch.reps : set.reps,
    rir: patch.rir !== undefined ? patch.rir : (set.rir ?? null),
  }
  const willDone = Number.isFinite(nextVals.reps) && nextVals.reps > 0
  // No-op guard: identical values AND already in the target done-state.
  if (
    set.weight === nextVals.weight && set.reps === nextVals.reps &&
    (set.rir ?? null) === (nextVals.rir ?? null) && set.done === willDone
  ) return session

  const next = clone(session)
  const s = next.exercises[exIdx].sets[setIdx]
  s.weight = nextVals.weight
  s.reps = nextVals.reps
  s.rir = nextVals.rir
  s.done = willDone
  s.ts = Date.now()
  return next
}

// Edit a previously recorded set (weight/reps/rir). Same immutability + no-op
// guard as completeSet; eligibility is recomputed live wherever the summary is
// read, so no cached verdict goes stale.
export const editSet = completeSet

// Clear a set back to empty (un-log). Returns a new session.
export function clearSet(session, exIdx, setIdx) {
  const set = session?.exercises?.[exIdx]?.sets?.[setIdx]
  if (!set) return session
  const next = clone(session)
  const s = next.exercises[exIdx].sets[setIdx]
  s.weight = null; s.reps = null; s.rir = null; s.done = false; delete s.ts
  return next
}

// Progress across the whole session: exercises + sets done vs total.
export function sessionProgress(session) {
  const exs = session?.exercises || []
  let setsDone = 0, setsTotal = 0, exDone = 0
  for (const ex of exs) {
    const w = workingSets(ex)
    setsTotal += w.length
    setsDone += w.filter(setDone).length
    if (exerciseComplete(ex)) exDone++
  }
  return { exercisesDone: exDone, exercisesTotal: exs.length, setsDone, setsTotal }
}

// The exercise index to resume at: the first with an unfinished set, else the
// last (everything done). Used to restore the cursor on reload.
export function resumeExerciseIndex(session) {
  const exs = session?.exercises || []
  for (let i = 0; i < exs.length; i++) if (!exerciseComplete(exs[i])) return i
  return Math.max(0, exs.length - 1)
}

// Resolve the prescription for a session exercise (per-exercise fields first).
export function sessionPrescription(ex) {
  const t = ex?.target || {}
  return prescriptionFor(ex, {
    sets: t.sets, repLow: t.repLow ?? ex?.repLow, repHigh: t.repHigh ?? ex?.repHigh,
    bodyweight: ex?.bodyweight,
  })
}

// Post-set feedback against the exercise's prescribed RIR band.
export function setFeedback(ex, rir) {
  return rirFeedback(rir, sessionPrescription(ex))
}

// End-of-exercise read: what the logged sets earned and the next-session move.
// Pure — derived from this session's sets via the shared engine, so the verdict
// matches what the next session will actually recommend.
export function exerciseSummary(ex) {
  const rx = sessionPrescription(ex)
  const done = workingSets(ex).filter(setDone).map((s) => ({ weight: s.weight, reps: s.reps, rir: s.rir }))
  const rec = recommendProgression(done, rx)
  const reps = done.map((s) => s.reps)
  const volume = done.reduce((sum, s) => sum + (s.weight || 0) * (s.reps || 0), 0)
  return {
    id: ex.id, name: ex.name,
    setsDone: done.length, totalSets: workingSets(ex).length,
    reps, volume,
    action: rec.action, headline: progressionHeadline(rec.action),
    message: rec.message, nextWeight: rec.weight, nextReps: rec.reps,
  }
}

// Whole-workout rollup for the completion screen. Volume = sum(weight x reps)
// over completed working sets. PRs require supporting history: pass
// `bestBefore(exId) -> { weight } | null` (the heaviest clean working set on
// record BEFORE today); a PR is only reported when that history exists and today
// beat it. With no history function, no PRs are claimed.
export function workoutSummary(session, bestBefore = null) {
  const exs = session?.exercises || []
  let totalSets = 0, totalReps = 0, totalVolume = 0
  const perExercise = []
  const prs = []
  const increases = []
  const holds = []
  const reductions = []
  for (const ex of exs) {
    const s = exerciseSummary(ex)
    if (s.setsDone === 0) continue
    perExercise.push(s)
    totalSets += s.setsDone
    totalReps += s.reps.reduce((a, b) => a + b, 0)
    totalVolume += s.volume
    if (s.action === 'increase') increases.push(s)
    else if (s.action === 'reduce') reductions.push(s)
    else holds.push(s)
    if (bestBefore && !ex.bodyweight) {
      const prev = bestBefore(ex.id)
      const topToday = workingSets(ex).filter(setDone).reduce((m, x) => Math.max(m, x.weight || 0), 0)
      if (prev && Number.isFinite(prev.weight) && topToday > prev.weight) {
        prs.push({ id: ex.id, name: ex.name, weight: topToday, prev: prev.weight })
      }
    }
  }
  return {
    exercisesCompleted: perExercise.length,
    totalSets, totalReps, totalVolume,
    perExercise, prs, increases, holds, reductions,
  }
}
