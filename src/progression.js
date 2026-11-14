/* progression.js — centralized, pure, testable progressive-overload engine.
 *
 * The one place double-progression lives. No React, no state, no I/O: it takes a
 * list of prior WORKING sets plus a prescription and returns a recommendation.
 * train.js (session build) and TrainFlow (summaries/feedback) both call in here
 * so the methodology is identical everywhere and unit-testable in isolation.
 *
 * Double progression, in one breath: keep the load fixed and climb reps across
 * EVERY working set to the top of the range at the target effort; only then add
 * the smallest practical increment and build the reps back up from the bottom.
 *
 * RIR = reps in reserve = clean reps left in the tank. Lower RIR = harder. We
 * never push to failure as policy: the target is a band (e.g. 1–2 RIR).
 */

// ---- equipment-aware increments --------------------------------------------

// The smallest practical load jump for an exercise. Dumbbells move in per-hand
// steps (commonly 5 lb), machines/cables in a stack plate, barbells in 5 lb.
// An explicit per-exercise `inc` always wins; otherwise infer from equipment.
export function incrementFor(ex) {
  if (!ex) return 5
  if (Number.isFinite(ex.inc) && ex.inc > 0) return ex.inc
  if (ex.db) return 5 // per dumbbell
  if (ex.machine || ex.cable) return 5
  return 5 // barbell / default
}

// Resolve the full prescription for an exercise: per-exercise overrides first,
// then a per-exercise `prescription` block, then sane role-based defaults.
// restSec: compounds rest longer (2–3 min) than isolation (90–120 s).
export function prescriptionFor(ex, extra = {}) {
  const p = ex?.prescription || {}
  const isComp = ex?.role === 'compound'
  return {
    sets: num(extra.sets, p.sets, ex?.sets, 3),
    repLow: num(extra.repLow, p.repLow, ex?.repLow, 8),
    repHigh: num(extra.repHigh, p.repHigh, ex?.repHigh, 12),
    rirMin: num(extra.rirMin, p.rirMin, ex?.rirMin, 1),
    rirMax: num(extra.rirMax, p.rirMax, ex?.rirMax, 2),
    inc: incrementFor({ ...ex, ...extra }),
    restSec: num(extra.restSec, p.restSec, ex?.restSec, isComp ? 150 : 105),
    bodyweight: !!(extra.bodyweight ?? ex?.bodyweight),
  }
}

function num(...vals) {
  for (const v of vals) if (Number.isFinite(v)) return v
  return vals[vals.length - 1]
}

const roundToInc = (w, inc) => (w == null ? null : Math.max(0, Math.round(w / inc) * inc))

// ---- the core recommendation ------------------------------------------------

// recommendProgression(prevSets, rx) — the engine.
//
// prevSets: the WORKING sets from the last comparable session, in performed
//   order, each { weight, reps, rir } (rir may be null/undefined = not logged).
//   Warm-ups are excluded by the caller. For bodyweight lifts weight may be 0.
// rx: { repLow, repHigh, rirMin, rirMax, inc, bodyweight? }.
//
// Returns { action, weight, reps, increment, message, basis }:
//   action 'insufficient' — no usable history; recommend nothing, don't invent.
//   action 'reduce'       — the top load is too heavy for the range; ease off.
//   action 'maintain'     — hold the load; climb reps (or log RIR) first.
//   action 'increase'     — every set topped the range at target effort; add inc.
// `weight` is the recommended working load for THIS session (null when unknown).
// `reps` is the rep goal to aim for. `basis` echoes the read for transparency.
export function recommendProgression(prevSets, rx) {
  const inc = Number.isFinite(rx?.inc) && rx.inc > 0 ? rx.inc : 5
  const repLow = num(rx?.repLow, 8)
  const repHigh = num(rx?.repHigh, 12)
  const rirMin = num(rx?.rirMin, 1)
  const rirMax = num(rx?.rirMax, 2)
  const bw = !!rx?.bodyweight

  // Keep only real working sets: reps logged, and a weight present (0 OK for
  // bodyweight added-load lifts). This is also where warm-ups would be dropped
  // if any slipped through — a warm-up carries far fewer reps at a lighter load,
  // but the caller already separates them, so we trust the input here.
  const sets = (prevSets || []).filter(
    (s) => s && Number.isFinite(s.reps) && s.reps > 0 && (bw || (Number.isFinite(s.weight) && s.weight > 0)),
  )
  if (!sets.length) {
    return {
      action: 'insufficient', weight: null, reps: repLow, increment: inc,
      basis: { sets: 0 },
      message: bw
        ? 'No history on record yet — do as many clean reps as you can with 1–2 in reserve, and we build from there.'
        : 'No history on record yet — pick a load you can keep in the rep range with 1–2 in reserve, and we calibrate from here.',
    }
  }

  // Anchor on the top working load. Standard double progression runs every
  // working set at one load; if sets were ramped (40 / 55 / 70), the heaviest is
  // the working load and lighter sets were effectively warm-ups toward it.
  const topWeight = sets.reduce((m, s) => Math.max(m, s.weight || 0), 0)
  const working = bw ? sets : sets.filter((s) => (s.weight || 0) >= topWeight) // the sets AT the top load, in order
  const nSets = working.length
  const minReps = Math.min(...working.map((s) => s.reps))
  const firstReps = working[0].reps
  const rirKnown = working.every((s) => Number.isFinite(s.rir))
  const allHitTop = working.every((s) => s.reps >= repHigh)
  const basis = { sets: nSets, topWeight, minReps, firstReps, rirKnown, allHitTop }
  const load = bw ? (topWeight || 0) : topWeight
  const unit = bw && topWeight > 0 ? ` +${topWeight} lb` : bw ? '' : ' lb'
  const show = (w) => (bw ? (w > 0 ? `+${w} lb` : 'bodyweight') : `${w} lb`)

  // SCENARIO A — below the minimum on the FIRST working set (fully fresh): the
  // load is genuinely too heavy for the range. Ease off. A later set dipping
  // below min is accumulated fatigue, NOT a too-heavy load — we hold there.
  if (firstReps < repLow && !bw) {
    const lower = roundToInc(Math.max(inc, topWeight - inc), inc)
    return {
      action: 'reduce', weight: lower, reps: repLow, increment: inc, basis,
      message: `Opened with ${firstReps} reps at ${topWeight} lb — below your ${repLow}-rep floor. Ease to ${lower} lb and own the ${repLow}–${repHigh} range.`,
    }
  }

  // SCENARIO C — every working set reached the top of the range. The rep
  // criterion for adding load is met across the board.
  if (allHitTop) {
    // Honor RIR: if it wasn't logged, don't assume the effort justified a jump —
    // hold the load and ask for RIR so the next read is trustworthy.
    if (!rirKnown) {
      return {
        action: 'maintain', weight: load, reps: repHigh, increment: inc, basis,
        message: `Every set hit ${repHigh}+ reps at ${show(load)} — strong. Log your reps-in-reserve this time: once that confirms ${rirMin}–${rirMax} left, we add load.`,
      }
    }
    const next = bw ? topWeight + inc : roundToInc(topWeight + inc, inc)
    return {
      action: 'increase', weight: next, reps: repLow, increment: inc, basis,
      message: bw
        ? `Topped the range at ${nSets > 1 ? 'every set' : 'your set'}${unit} — strong. Add ${inc} lb and build the reps back from ${repLow}.`
        : `Every set reached ${repHigh} reps at ${rirMin}–${rirMax} RIR. Step to ${next} lb and rebuild from ${repLow}.`,
    }
  }

  // SCENARIO B / D — in range but not topped out yet: hold the load and push
  // the reps. The goal is the smallest clean climb on the weakest set, capped at
  // the top of the range. (A later set below min lands here too: hold, recover
  // the reps.) This is the common week-to-week state.
  const goal = Math.min(repHigh, minReps + 1)
  return {
    action: 'maintain', weight: load, reps: goal, increment: inc, basis,
    message: minReps < repLow
      ? `Hold ${show(load)} and rebuild to ${repLow}+ clean reps on every set before chasing the top.`
      : `Hold ${show(load)} and push every set toward ${repHigh} reps at ${rirMin}–${rirMax} RIR — aim ${goal} next.`,
  }
}

// ---- post-set RIR feedback --------------------------------------------------

// Lightweight read after a single set is logged, comparing the logged RIR to the
// prescribed band. Non-punitive and actionable; never "you failed".
//   within  — effort on target, nothing to change.
//   tooEasy — RIR above the band: add a rep or a little load next set.
//   tooHard — RIR below the band (grinding): ease the load or reps next set.
export function rirFeedback(rir, rx) {
  if (!Number.isFinite(rir)) return null
  const rirMin = num(rx?.rirMin, 1)
  const rirMax = num(rx?.rirMax, 2)
  if (rir > rirMax) {
    return { tier: 'tooEasy', message: `${rir} in reserve — more in the tank than target. Add a rep or a touch of load next set.` }
  }
  if (rir < rirMin) {
    return { tier: 'tooHard', message: `${rir} in reserve — harder than target. Ease the load or reps a little so you're not grinding.` }
  }
  return { tier: 'within', message: `${rir} in reserve — right on target. Hold this effort.` }
}

// ---- transparency helper ----------------------------------------------------

// A plain, neutral one-liner explaining what the logged sets earned, for the
// end-of-exercise summary. Presents a recommendation, never a guarantee.
export function progressionHeadline(action) {
  switch (action) {
    case 'increase': return 'Ready to increase'
    case 'reduce': return 'Consider reducing the load'
    case 'insufficient': return 'Calibrating'
    default: return 'Keep building reps'
  }
}
