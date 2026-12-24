/* ---------- training engine (pure) ------------------------------------------
 * The "brains" of the trainer. Given the full app state and today's date, it
 * decides ONE authoritative session: which day-type (Push/Pull/Legs or Rest),
 * which lagging body part to emphasize, and the exact exercises — warm-up,
 * working sets (with double-progression targets pre-filled from history), and a
 * full cooldown stretch routine. The user never picks or swaps anything.
 *
 * Everything here is a pure function of `state` + `dateIso`; no React, no I/O.
 * Weights are pounds (lb). Progressive overload = double progression: hold the
 * weight and add a rep until the top of the range, then bump weight (smart
 * per-exercise jump) and reset reps to the bottom.
 *
 * The periodization layer (periodize.js) sits on top: it decides this week's
 * intent (accumulate / progress / heavy / deload) and modifies the targets
 * accordingly. Heavy + deload weeks are kept OFF the double-progression ledger so
 * the standard build weeks keep marching cleanly.
 * -------------------------------------------------------------------------- */
import { trainingPhase } from './periodize'
import { gymMakeup, stepsHit } from './makeup'
import { nextType as rotationNext, rotationState, PPL_LABEL, PPL } from './rotation'
import { phaseIntensity } from './phase'
import { templateFor } from './schedule'
import { recommendProgression, prescriptionFor } from './progression'
import { recoveryState } from './sleep'

// ---- libraries --------------------------------------------------------------

// Working-set exercise library (commercial gym, full equipment). `inc` is the
// smart weight jump in lb when double progression tops out. `emph` lists the
// lagging body parts an exercise serves, so emphasis days can pull from here.
export const EXERCISES = {
  // --- PUSH ---
  bench_press:        { name: 'Barbell Bench Press',        day: 'push', muscle: 'chest',     role: 'compound',   sets: 4, repLow: 6,  repHigh: 10, inc: 5 },
  db_bench_press:     { name: 'Dumbbell Bench Press',       day: 'push', muscle: 'chest',     role: 'compound',   sets: 3, repLow: 6,  repHigh: 10, inc: 5,  db: true },
  incline_db_press:   { name: 'Incline Dumbbell Press',     day: 'push', muscle: 'chest',     role: 'compound',   sets: 3, repLow: 8,  repHigh: 12, inc: 5,  db: true },
  shoulder_press:     { name: 'Seated DB Shoulder Press',   day: 'push', muscle: 'shoulders', role: 'compound',   sets: 3, repLow: 8,  repHigh: 12, inc: 5,  db: true },
  lateral_raise:      { name: 'Cable Lateral Raise',        day: 'push', muscle: 'shoulders', role: 'isolation',  sets: 3, repLow: 12, repHigh: 18, inc: 5,  emph: ['side-delts'] },
  cable_fly:          { name: 'Cable Chest Fly',            day: 'push', muscle: 'chest',     role: 'isolation',  sets: 3, repLow: 12, repHigh: 15, inc: 5 },
  triceps_pushdown:   { name: 'Triceps Rope Pushdown',      day: 'push', muscle: 'triceps',   role: 'isolation',  sets: 3, repLow: 10, repHigh: 15, inc: 5 },
  overhead_ext:       { name: 'Overhead Cable Extension',   day: 'push', muscle: 'triceps',   role: 'isolation',  sets: 3, repLow: 10, repHigh: 15, inc: 5 },

  // --- PULL ---
  pull_up:            { name: 'Pull-Up',                     day: 'pull', muscle: 'back',      role: 'compound',   sets: 3, repLow: 5,  repHigh: 15, inc: 5,  bodyweight: true, emph: ['lats'] },
  lat_pulldown:       { name: 'Lat Pulldown',               day: 'pull', muscle: 'back',      role: 'compound',   sets: 4, repLow: 8,  repHigh: 12, inc: 5,  emph: ['lats'] },
  barbell_row:        { name: 'Barbell Row',                day: 'pull', muscle: 'back',      role: 'compound',   sets: 3, repLow: 8,  repHigh: 12, inc: 5 },
  seated_row:         { name: 'Seated Cable Row',           day: 'pull', muscle: 'back',      role: 'compound',   sets: 3, repLow: 10, repHigh: 14, inc: 5,  emph: ['lats'] },
  chest_supported_row:{ name: 'Chest-Supported Row',        day: 'pull', muscle: 'back',      role: 'compound',   sets: 3, repLow: 8,  repHigh: 12, inc: 5 },
  rear_delt_fly:      { name: 'Reverse Pec-Deck Fly',       day: 'pull', muscle: 'shoulders', role: 'isolation',  sets: 3, repLow: 12, repHigh: 18, inc: 5,  emph: ['rear-delts'] },
  face_pull:          { name: 'Cable Face Pull',            day: 'pull', muscle: 'shoulders', role: 'isolation',  sets: 3, repLow: 15, repHigh: 20, inc: 5,  emph: ['rear-delts'] },
  shrug:              { name: 'Dumbbell Shrug',             day: 'pull', muscle: 'traps',     role: 'isolation',  sets: 3, repLow: 12, repHigh: 15, inc: 5,  emph: ['neck'], db: true },
  db_curl:            { name: 'Incline Dumbbell Curl',      day: 'pull', muscle: 'biceps',    role: 'isolation',  sets: 3, repLow: 8,  repHigh: 12, inc: 5,  db: true },
  preacher_curl:      { name: 'Preacher Curl',              day: 'pull', muscle: 'biceps',    role: 'isolation',  sets: 3, repLow: 10, repHigh: 15, inc: 5,  db: true },
  reverse_curl:       { name: 'Reverse EZ-Bar Curl',        day: 'pull', muscle: 'forearms',  role: 'isolation',  sets: 2, repLow: 10, repHigh: 15, inc: 5,  emph: ['forearms'] },
  cable_curl:         { name: 'Cable Biceps Curl',          day: 'pull', muscle: 'biceps',    role: 'isolation',  sets: 2, repLow: 10, repHigh: 15, inc: 5 },
  hammer_curl:        { name: 'Hammer Curl',                day: 'pull', muscle: 'biceps',    role: 'isolation',  sets: 3, repLow: 10, repHigh: 14, inc: 5,  emph: ['forearms'], db: true },
  wrist_curl:         { name: 'Seated Wrist Curl',          day: 'pull', muscle: 'forearms',  role: 'isolation',  sets: 3, repLow: 12, repHigh: 20, inc: 5,  emph: ['forearms'] },
  back_ext:           { name: 'Back Extension',             day: 'pull', muscle: 'lower-back',role: 'isolation',  sets: 3, repLow: 12, repHigh: 15, inc: 5,  emph: ['lower-back'] },

  // --- LEGS ---
  squat:              { name: 'Barbell Back Squat',         day: 'legs', muscle: 'quads',     role: 'compound',   sets: 4, repLow: 6,  repHigh: 10, inc: 10 },
  rdl:                { name: 'Romanian Deadlift',          day: 'legs', muscle: 'hamstrings',role: 'compound',   sets: 3, repLow: 8,  repHigh: 12, inc: 10, emph: ['glutes', 'lower-back'] },
  hip_thrust:         { name: 'Barbell Hip Thrust',         day: 'legs', muscle: 'glutes',    role: 'compound',   sets: 3, repLow: 8,  repHigh: 12, inc: 10, emph: ['glutes'] },
  leg_press:          { name: 'Leg Press',                  day: 'legs', muscle: 'quads',     role: 'compound',   sets: 3, repLow: 10, repHigh: 15, inc: 10 },
  goblet_squat:       { name: 'Goblet Squat',               day: 'legs', muscle: 'quads',     role: 'compound',   sets: 3, repLow: 8,  repHigh: 12, inc: 5,  db: true },
  bulgarian_split_squat:{ name: 'Bulgarian Split Squat',    day: 'legs', muscle: 'quads',     role: 'compound',   sets: 2, repLow: 8,  repHigh: 10, inc: 5,  db: true, unilateral: true },
  reverse_lunge:      { name: 'Reverse Lunge',              day: 'legs', muscle: 'quads',     role: 'compound',   sets: 2, repLow: 8,  repHigh: 12, inc: 5,  db: true, unilateral: true },
  farmers_carry:      { name: "Farmer's Carry",             day: 'legs', muscle: 'full body', role: 'compound',   sets: 3, repLow: 20, repHigh: 40, inc: 5,  db: true, hold: true },
  leg_curl:           { name: 'Seated Leg Curl',            day: 'legs', muscle: 'hamstrings',role: 'isolation',  sets: 3, repLow: 10, repHigh: 15, inc: 5 },
  leg_ext:            { name: 'Leg Extension',              day: 'legs', muscle: 'quads',     role: 'isolation',  sets: 3, repLow: 12, repHigh: 15, inc: 5 },
  cable_kickback:     { name: 'Cable Glute Kickback',       day: 'legs', muscle: 'glutes',    role: 'isolation',  sets: 3, repLow: 12, repHigh: 15, inc: 5,  emph: ['glutes'] },
  calf_raise:         { name: 'Standing Calf Raise',        day: 'legs', muscle: 'calves',    role: 'isolation',  sets: 4, repLow: 10, repHigh: 15, inc: 10, emph: ['calves'] },
  seated_calf_raise:  { name: 'Seated Calf Raise',          day: 'legs', muscle: 'calves',    role: 'isolation',  sets: 3, repLow: 12, repHigh: 15, inc: 5,  emph: ['calves'] },
  tib_raise:          { name: 'Tibialis Raise',             day: 'legs', muscle: 'tibialis',  role: 'isolation',  sets: 3, repLow: 15, repHigh: 20, inc: 5,  emph: ['tibialis'] },

  // --- CORE (the priority block — trained first, progressed like a main lift) ---
  // Chosen to load progressively (add weight over time) rather than endless
  // bodyweight reps. `core` groups them: one 'anterior' + one 'rotation' per day.
  cable_crunch:       { name: 'Cable Crunch',               day: 'core', muscle: 'core',      role: 'isolation',  sets: 3, repLow: 10, repHigh: 15, inc: 5,  core: 'anterior' },
  hanging_leg_raise:  { name: 'Hanging Leg Raise',          day: 'core', muscle: 'core',      role: 'isolation',  sets: 3, repLow: 8,  repHigh: 15, inc: 5,  core: 'anterior' },
  weighted_situp:     { name: 'Weighted Decline Sit-Up',    day: 'core', muscle: 'core',      role: 'isolation',  sets: 3, repLow: 10, repHigh: 15, inc: 5,  core: 'anterior' },
  ab_wheel:           { name: 'Ab-Wheel Rollout',           day: 'core', muscle: 'core',      role: 'isolation',  sets: 3, repLow: 8,  repHigh: 15, inc: 5,  core: 'anterior' },
  cable_woodchop:     { name: 'Cable Woodchopper',          day: 'core', muscle: 'core',      role: 'isolation',  sets: 3, repLow: 12, repHigh: 15, inc: 5,  core: 'rotation' },
  pallof_press:       { name: 'Pallof Press',               day: 'core', muscle: 'core',      role: 'isolation',  sets: 3, repLow: 12, repHigh: 15, inc: 5,  core: 'rotation' },
  // Absolute-beginner core: floor-based bodyweight, no skill or equipment.
  crunch:             { name: 'Floor Crunch',               day: 'core', muscle: 'core',      role: 'isolation',  sets: 3, repLow: 12, repHigh: 20, inc: 5,  core: 'anterior' },
  reverse_crunch:     { name: 'Reverse Crunch',             day: 'core', muscle: 'core',      role: 'isolation',  sets: 3, repLow: 10, repHigh: 15, inc: 5,  core: 'anterior' },
  dead_bug:           { name: 'Dead Bug',                   day: 'core', muscle: 'core',      role: 'isolation',  sets: 3, repLow: 8,  repHigh: 12, inc: 5,  core: 'anterior' },
  lying_leg_raise:    { name: 'Lying Leg Raise',            day: 'core', muscle: 'core',      role: 'isolation',  sets: 3, repLow: 10, repHigh: 15, inc: 5,  core: 'anterior' },
  glute_bridge:       { name: 'Glute Bridge',               day: 'core', muscle: 'core',      role: 'isolation',  sets: 3, repLow: 12, repHigh: 20, inc: 5,  core: 'rotation' },
  bird_dog:           { name: 'Bird Dog',                   day: 'core', muscle: 'core',      role: 'isolation',  sets: 3, repLow: 8,  repHigh: 12, inc: 5,  core: 'rotation' },
  bicycle_crunch:     { name: 'Bicycle Crunch',             day: 'core', muscle: 'core',      role: 'isolation',  sets: 3, repLow: 12, repHigh: 20, inc: 5,  core: 'rotation' },
  side_plank:         { name: 'Side Plank',                 day: 'core', muscle: 'core',      role: 'isolation',  sets: 2, repLow: 20, repHigh: 45, inc: 5,  core: 'rotation', hold: true },
}

// The core priority pools — one anterior (flexion/lower-ab) + one stability/
// rotation each session, rotated by session count. Beginner floor moves only.
const CORE_ANTERIOR = ['crunch', 'reverse_crunch', 'dead_bug', 'lying_leg_raise']
const CORE_ROTATION = ['bird_dog', 'glute_bridge', 'bicycle_crunch']
const pickCore = (n) => [CORE_ANTERIOR[n % CORE_ANTERIOR.length], CORE_ROTATION[n % CORE_ROTATION.length]]

// Two-dumbbell lifts: log ONE dumbbell's weight (the convention), not the pair.
export const DB_EXERCISES = new Set(['incline_db_press', 'shoulder_press', 'db_curl', 'hammer_curl', 'shrug', 'db_bench_press', 'goblet_squat', 'bulgarian_split_squat', 'reverse_lunge', 'farmers_carry'])

// Per day-type: the spine of the session. `core` always runs; `emphasisPool`
// holds extra isolation work pulled in when a lagging part is emphasized.
const DAY_PLAN = {
  push: { label: 'Push', muscles: ['chest', 'shoulders', 'triceps'],
          core: ['bench_press', 'incline_db_press', 'shoulder_press', 'cable_fly', 'triceps_pushdown'],
          emphasisPool: { 'side-delts': ['lateral_raise'], neck: ['shrug'], calves: ['calf_raise'] } },
  pull: { label: 'Pull', muscles: ['back', 'biceps', 'rear-delts'],
          core: ['pull_up', 'lat_pulldown', 'barbell_row', 'db_curl', 'hammer_curl'],
          emphasisPool: { lats: ['seated_row'], 'rear-delts': ['rear_delt_fly', 'face_pull'], forearms: ['wrist_curl'], 'lower-back': ['back_ext'], neck: ['shrug'] } },
  legs: { label: 'Legs', muscles: ['quads', 'hamstrings', 'glutes'],
          core: ['squat', 'rdl', 'leg_press', 'leg_curl', 'leg_ext'],
          emphasisPool: { glutes: ['hip_thrust', 'cable_kickback'], calves: ['calf_raise'], tibialis: ['tib_raise'], 'lower-back': ['back_ext'] } },
  // Upper/Lower — for the 5-day split (Push/Pull/Legs/Upper/Lower). Composed from
  // the same exercise pool, so progression/prefill carries across day-types.
  upper: { label: 'Upper', muscles: ['chest', 'back', 'shoulders', 'biceps', 'triceps'],
          core: ['bench_press', 'barbell_row', 'shoulder_press', 'pull_up', 'triceps_pushdown', 'db_curl'],
          emphasisPool: { 'side-delts': ['lateral_raise'], 'rear-delts': ['rear_delt_fly', 'face_pull'], lats: ['seated_row'], forearms: ['hammer_curl'], neck: ['shrug'] } },
  lower: { label: 'Lower', muscles: ['quads', 'hamstrings', 'glutes', 'calves'],
          core: ['squat', 'rdl', 'leg_press', 'leg_curl', 'calf_raise'],
          emphasisPool: { glutes: ['hip_thrust', 'cable_kickback'], calves: ['calf_raise'], tibialis: ['tib_raise'], 'lower-back': ['back_ext'] } },
}

// Lagging body parts that biomechanically belong to each day (rotation order =
// priority). The engine emphasizes one per session, least-recently-hit first.
const LAGGING_BY_DAY = {
  push: ['side-delts', 'neck', 'calves'],
  pull: ['lats', 'rear-delts', 'forearms', 'lower-back', 'neck'],
  legs: ['glutes', 'calves', 'tibialis', 'lower-back'],
  upper: ['side-delts', 'rear-delts', 'lats', 'forearms', 'neck'],
  lower: ['glutes', 'calves', 'tibialis', 'lower-back'],
}

// Warm-up: a general primer plus day-specific activation. Optional treadmill is
// offered, never forced. `hold` null = no countdown (these are dynamic).
const WARMUPS = {
  push: [
    { id: 'wu_treadmill', name: 'Treadmill Walk', instruction: 'Five easy minutes to warm up. Optional — skip if you walked in.', optional: true, cardio: true, hold: null },
    { id: 'wu_arm_circles', name: 'Arm Circles', instruction: 'Twenty forward, twenty back. Loosen the shoulders.', hold: null },
    { id: 'wu_band_pullapart', name: 'Band Pull-Aparts', instruction: 'Two sets of fifteen. Wake up the upper back before pressing.', hold: null },
    { id: 'wu_light_press', name: 'Light Press Ramp', instruction: 'One light set of the first press to groove the pattern.', hold: null },
  ],
  pull: [
    { id: 'wu_treadmill', name: 'Treadmill Walk', instruction: 'Five easy minutes to warm up. Optional — skip if you walked in.', optional: true, cardio: true, hold: null },
    { id: 'wu_scap_pullup', name: 'Scapular Hangs', instruction: 'Two sets of ten scapular pulls from a bar. Set the shoulder blades.', hold: null },
    { id: 'wu_band_pullapart', name: 'Band Pull-Aparts', instruction: 'Two sets of fifteen. Prime the rear delts and mid-back.', hold: null },
    { id: 'wu_light_pulldown', name: 'Light Pulldown Ramp', instruction: 'One light set to feel the lats engage.', hold: null },
  ],
  legs: [
    { id: 'wu_treadmill', name: 'Treadmill Walk', instruction: 'Five easy minutes to warm up. Optional — skip if you walked in.', optional: true, cardio: true, hold: null },
    { id: 'wu_leg_swings', name: 'Leg Swings', instruction: 'Fifteen each leg, front-to-back and side-to-side.', hold: null },
    { id: 'wu_bodyweight_squat', name: 'Bodyweight Squats', instruction: 'Two sets of fifteen, full depth. Open the hips and knees.', hold: null },
    { id: 'wu_light_squat', name: 'Light Squat Ramp', instruction: 'Empty bar, then one light set to groove depth.', hold: null },
  ],
  upper: [
    { id: 'wu_treadmill', name: 'Treadmill Walk', instruction: 'Five easy minutes to warm up. Optional — skip if you walked in.', optional: true, cardio: true, hold: null },
    { id: 'wu_arm_circles', name: 'Arm Circles', instruction: 'Twenty forward, twenty back. Loosen the shoulders.', hold: null },
    { id: 'wu_band_pullapart', name: 'Band Pull-Aparts', instruction: 'Two sets of fifteen. Prime the upper back and rear delts.', hold: null },
    { id: 'wu_light_press', name: 'Light Press Ramp', instruction: 'One light set of the first press to groove the pattern.', hold: null },
  ],
  lower: [
    { id: 'wu_treadmill', name: 'Treadmill Walk', instruction: 'Five easy minutes to warm up. Optional — skip if you walked in.', optional: true, cardio: true, hold: null },
    { id: 'wu_leg_swings', name: 'Leg Swings', instruction: 'Fifteen each leg, front-to-back and side-to-side.', hold: null },
    { id: 'wu_bodyweight_squat', name: 'Bodyweight Squats', instruction: 'Two sets of fifteen, full depth. Open the hips and knees.', hold: null },
    { id: 'wu_light_squat', name: 'Light Squat Ramp', instruction: 'Empty bar, then one light set to groove depth.', hold: null },
  ],
}

// Full cooldown stretch routine per day. `hold` seconds => the card shows a
// countdown you start; `hold: null` => dynamic, no timer.
const COOLDOWNS = {
  push: [
    { id: 'st_doorway_chest', name: 'Doorway Chest Stretch', instruction: 'Forearm on the frame, step through until you feel the chest open. Each side.', hold: 30 },
    { id: 'st_cross_shoulder', name: 'Cross-Body Shoulder', instruction: 'Pull the arm across your chest. Each side.', hold: 30 },
    { id: 'st_overhead_tri', name: 'Overhead Triceps', instruction: 'Reach down your back, gentle press on the elbow. Each side.', hold: 30 },
    { id: 'st_neck_lateral', name: 'Neck Lateral Stretch', instruction: 'Ear to shoulder, light hand assist. Each side.', hold: 20 },
  ],
  pull: [
    { id: 'st_lat_hang', name: 'Lat Hang Stretch', instruction: 'Hang from a bar or hold a post and lean back to lengthen the lats.', hold: 30 },
    { id: 'st_child_pose', name: "Child's Pose Reach", instruction: 'Sit back on your heels, reach long, sink the chest.', hold: 40 },
    { id: 'st_biceps_wall', name: 'Biceps Wall Stretch', instruction: 'Palm on the wall behind you, rotate away. Each side.', hold: 30 },
    { id: 'st_forearm', name: 'Forearm Flexor Stretch', instruction: 'Arm out, gently pull the fingers back. Each side.', hold: 25 },
  ],
  legs: [
    { id: 'st_kneeling_hip', name: 'Kneeling Hip Flexor', instruction: 'Half-kneel, tuck the pelvis, push the hips forward. Each side.', hold: 40 },
    { id: 'st_seated_ham', name: 'Seated Hamstring Reach', instruction: 'Leg extended in front, hinge forward over it. Each side.', hold: 40 },
    { id: 'st_pigeon_glute', name: 'Pigeon Glute Stretch', instruction: 'Shin across in front, fold forward over it. Each side.', hold: 45 },
    { id: 'st_calf_wall', name: 'Calf Wall Stretch', instruction: 'Back leg straight, heel down, lean into the wall. Each side.', hold: 30 },
    { id: 'st_quad_stand', name: 'Standing Quad Stretch', instruction: 'Heel to glute, knees together. Each side.', hold: 30 },
  ],
  upper: [
    { id: 'st_doorway_chest', name: 'Doorway Chest Stretch', instruction: 'Forearm on the frame, step through until you feel the chest open. Each side.', hold: 30 },
    { id: 'st_cross_shoulder', name: 'Cross-Body Shoulder', instruction: 'Pull the arm across your chest. Each side.', hold: 30 },
    { id: 'st_lat_hang', name: 'Lat Hang Stretch', instruction: 'Hang from a bar or hold a post and lean back to lengthen the lats.', hold: 30 },
    { id: 'st_biceps_wall', name: 'Biceps Wall Stretch', instruction: 'Palm on the wall behind you, rotate away. Each side.', hold: 30 },
  ],
  lower: [
    { id: 'st_kneeling_hip', name: 'Kneeling Hip Flexor', instruction: 'Half-kneel, tuck the pelvis, push the hips forward. Each side.', hold: 40 },
    { id: 'st_seated_ham', name: 'Seated Hamstring Reach', instruction: 'Leg extended in front, hinge forward over it. Each side.', hold: 40 },
    { id: 'st_pigeon_glute', name: 'Pigeon Glute Stretch', instruction: 'Shin across in front, fold forward over it. Each side.', hold: 45 },
    { id: 'st_calf_wall', name: 'Calf Wall Stretch', instruction: 'Back leg straight, heel down, lean into the wall. Each side.', hold: 30 },
    { id: 'st_quad_stand', name: 'Standing Quad Stretch', instruction: 'Heel to glute, knees together. Each side.', hold: 30 },
  ],
}

// ---- gym hours (a hard fact about the owner's gym) --------------------------
// Opens 8 AM every day. Closes 10 PM Mon–Thu, 9 PM Fri, 7 PM Sat–Sun. The
// trainer won't tell you to lift when the place is shut, and warns when the
// window is too tight for a real session. Hours are 24h; JS getDay: Sun=0..Sat=6.
const GYM = { open: 8, closeByDow: { 0: 19, 1: 22, 2: 22, 3: 22, 4: 22, 5: 21, 6: 19 } }
const SESSION_BUFFER_MIN = 15  // breathing room beyond the raw session estimate before we say "hurry"

function fmtHour(h) {
  const ampm = h >= 12 ? 'PM' : 'AM'
  const hr = h % 12 === 0 ? 12 : h % 12
  return `${hr} ${ampm}`
}
// Open/closed + minutes until close for a given date and clock time.
export function gymStatus(dateIso, hour, minute = 0) {
  const dow = new Date(dateIso + 'T00:00:00').getDay()
  const closesAt = GYM.closeByDow[dow]
  const now = hour + minute / 60
  return {
    open: now >= GYM.open && now < closesAt,
    opensAt: GYM.open, closesAt,
    openLabel: fmtHour(GYM.open), closeLabel: fmtHour(closesAt),
    minsToClose: Math.max(0, Math.round((closesAt - now) * 60)),
  }
}

// ---- date helpers (date-only, local ISO YYYY-MM-DD) -------------------------

function daysBetween(aIso, bIso) {
  const a = new Date(aIso + 'T00:00:00'), b = new Date(bIso + 'T00:00:00')
  return Math.round((b - a) / 86400000)
}
// Monday-start week key, so "sessions this week" resets each Monday.
function weekKey(iso) {
  const d = new Date(iso + 'T00:00:00')
  const dow = (d.getDay() + 6) % 7 // Mon=0..Sun=6
  d.setDate(d.getDate() - dow)
  return d.toISOString().slice(0, 10)
}

// ---- history extraction -----------------------------------------------------

// Past *lifting* days, ascending: [{ date, day:'push'|'pull'|'legs', emphasis }].
// Reads new session shape; tolerates legacy `workout.type` ('Weights' => unknown
// day-type, still counts as a session but doesn't drive rotation).
export function liftingHistory(state, beforeIso) {
  const days = state.days || {}
  const out = []
  for (const date of Object.keys(days).sort()) {
    if (beforeIso && date >= beforeIso) continue
    const w = days[date].workout
    if (!w) continue
    const sess = w.session
    if (sess && sess.status === 'done' && DAY_PLAN[sess.dayType]) {
      out.push({ date, day: sess.dayType, emphasis: sess.emphasis || [] })
    } else if (w.did && w.type === 'Weights') {
      out.push({ date, day: null, emphasis: [] }) // legacy lift, day-type unknown
    }
  }
  return out
}

function sessionsThisWeek(hist, todayIso) {
  const wk = weekKey(todayIso)
  return hist.filter((h) => weekKey(h.date) === wk).length
}

// Day-types offered as manual swaps: the rotation three plus Upper/Lower, so you
// can run a 5-day split on demand. Auto-rotation stays push/pull/legs; Upper and
// Lower are opt-in (chosen via the swap), never force-scheduled.
const SWAP_TYPES = ['push', 'pull', 'legs', 'upper', 'lower']
// Days since a given day-type was last trained (Infinity if never). Drives the
// recovery guard on swaps — a day-type is "recovered" if it wasn't hit yesterday.
function daysSinceDayType(hist, dayType, todayIso) {
  const last = [...hist].reverse().find((h) => h.day === dayType)
  return last ? daysBetween(last.date, todayIso) : Infinity
}
const isRecovered = (hist, dayType, todayIso) => daysSinceDayType(hist, dayType, todayIso) >= 2

// ---- the decisions ----------------------------------------------------------

// Decide today's day-type and *why*. Returns { dayType, reason, rest } where
// dayType is 'push'|'pull'|'legs' or 'rest'. Flexible scheduling: behind on the
// weekly target => train; target met and freshly trained => rest.
export function decideDayType(state, todayIso) {
  const profile = state.profile || {}
  // An AI/user day-plan can override today's day-type outright (e.g. "make today a
  // Pull day" or "rest today"). It wins over the rotation until the plan is cleared.
  const planned = state.days?.[todayIso]?.plan?.trainingDayType
  if (planned === 'rest') return { dayType: 'rest', rest: true, planned: true, reason: 'Rest today — that was your plan for the day.' }
  if (planned && DAY_PLAN[planned]) return { dayType: planned, rest: false, planned: true, reason: `A ${DAY_PLAN[planned].label} session today — that was your plan for the day.` }
  // Training model: a ROLLING Push/Pull/Legs rotation, four days a week. The next
  // session is the least-recently-trained of the three and it advances ONLY when a
  // workout is completed (liftingHistory counts status:'done' only) — so a skipped
  // calendar day leaves the same session queued, never a weekday-pinned template.
  // The 6-month program's nutrition side (macro targets, phases, meal plan,
  // groceries) is driven off profile.program elsewhere and is untouched by this.
  const target = profile.gymTargetPerWeek || 4
  const hist = liftingHistory(state, todayIso) // exclude today; today is what we're deciding
  const last = hist[hist.length - 1]
  const lastTyped = [...hist].reverse().find((h) => h.day) // last day we know the type of
  const sinceLast = last ? daysBetween(last.date, todayIso) : Infinity
  const weekCount = sessionsThisWeek(hist, todayIso)

  // Rest recommendation: once the weekly target is met, recovery is the default
  // for the REST of the week — three sessions is the goal, a fourth isn't owed.
  // This used to also require training within ~a day (sinceLast <= 1), which made
  // the recommendation flip from rest to the next rotation day as soon as a
  // second rest day passed — e.g. trained Wed/Thu/Fri, still "rest" on Saturday
  // but "legs" on Sunday. Dropping that guard keeps it rest all week. You can
  // still train by swapping a day in; this is only the recommendation.
  if (weekCount >= target) {
    const reason = sinceLast <= 1
      ? `You've trained ${weekCount}× this week and lifted ${sinceLast === 0 ? 'today' : 'yesterday'}. Recover — walk, hit your steps, let the work land.`
      : `You've already hit your ${target} sessions this week. Rest the rest of the week — you can still train if you feel like it, but the work's done.`
    return { dayType: 'rest', rest: true, reason }
  }

  // Owed day: a day-type swapped out earlier is prioritized once it's recovered,
  // so swapping (e.g. legs → push for time) never quietly drops the skipped day.
  const owed = profile.owedDay
  if (owed && DAY_PLAN[owed] && isRecovered(hist, owed, todayIso)) {
    return { dayType: owed, rest: false, owed: true,
      reason: `${DAY_PLAN[owed].label} is owed — you swapped it out, and those muscles are recovered now.` }
  }

  // Rolling rotation over Push/Pull/Legs — least-recently-trained day is next, so a
  // neglected day jumps the cycle instead of waiting its turn. Rolling and
  // continuous: no week boundary, and it only moves on when you finish a session.
  const types = PPL
  const next = lastTyped ? rotationNext(hist, todayIso, types) : types[0]
  const plan = DAY_PLAN[next]
  const rs = rotationState(hist, todayIso, { targetPerWeek: target, types })
  let reason
  if (!lastTyped) {
    reason = `First session on record — we open the rotation with ${plan.label}.`
  } else if (rs.overdueType === next && rs.daysSince[next] != null) {
    reason = `${plan.label} is the longest out of the three — ${rs.daysSince[next]} days — so it jumps the rotation and comes up today. Even the split before piling volume elsewhere.`
  } else if (rs.imbalanced && rs.underTrained.includes(next)) {
    reason = `Your split is running heavy on ${rs.overTrained.map((t) => PPL_LABEL[t]).join('/')} lately — ${plan.label} is behind, so it's the call today.`
  } else {
    const ago = sinceLast === 1 ? 'yesterday' : sinceLast === Infinity ? 'a while ago' : `${sinceLast} days ago`
    reason = `Last lift was ${DAY_PLAN[lastTyped.day].label.toLowerCase()} ${ago} — those muscles are recovering, so today is ${plan.label}.`
  }
  return { dayType: next, rest: false, reason }
}

// Pick ONE lagging body part to emphasize for this day-type: the one belonging
// to this day that's gone longest without emphasis.
export function pickEmphasis(state, todayIso, dayType) {
  const candidates = LAGGING_BY_DAY[dayType] || []
  if (!candidates.length) return null
  const hist = liftingHistory(state, todayIso)
  let best = candidates[0], bestAgo = -1
  for (const part of candidates) {
    const lastHit = [...hist].reverse().find((h) => (h.emphasis || []).includes(part))
    const ago = lastHit ? daysBetween(lastHit.date, todayIso) : Infinity
    if (ago > bestAgo) { bestAgo = ago; best = part }
  }
  return best
}

// ---- progressive overload (double progression) ------------------------------

// The most recent performed sets logged for an exercise, scanning backwards. A
// set counts if it has reps + a weight — NOT gated on the `done` flag, since
// older sessions stored real numbers with done:false (the flag only became
// reliable once reps-entry auto-marked done). Skips deload + heavy weeks: those
// are prescribed OFF the standard ledger (light/low-rep), so they shouldn't set
// the baseline. Legacy sessions carry no phase and count as normal weeks.
function lastPerformed(state, exId, todayIso) {
  const days = state.days || {}
  for (const date of Object.keys(days).sort().reverse()) {
    if (date > todayIso) continue
    const sess = days[date].workout?.session
    if (!sess || sess.status !== 'done') continue // only finished sessions are history; never the one being built
    if (sess.phase === 'deload' || sess.phase === 'intensify') continue
    const ex = sess.exercises?.find((e) => e.id === exId)
    // Bodyweight lifts (pull-ups) count by reps alone — the "weight" is optional
    // added load, so a real set can carry weight 0/blank.
    const bw = EXERCISES[exId]?.bodyweight
    // Attach per-set RIR for the engine. New sessions store set.rir; older ones
    // carried a single exercise-level ex.rir — fall back to that so history
    // still feeds effort-aware progression. Null when neither exists.
    const exRir = Number.isFinite(ex?.rir) ? ex.rir : null
    const sets = (ex?.sets || [])
      .filter((s) => s.reps > 0 && (bw || s.weight > 0))
      .map((s) => ({ weight: s.weight, reps: s.reps, rir: Number.isFinite(s.rir) ? s.rir : exRir }))
    if (sets.length) return sets
  }
  return null
}

// The last completed session's working sets for an exercise, WITH its date — for
// showing "last time" in the active workout. Mirrors lastPerformed's filtering so
// the reference the user sees matches the baseline the progression engine used.
// Null when there's no history (first time → the card lets you enter starting
// values instead). Exported for the UI; lastPerformed stays private to the engine.
export function lastSessionFor(state, exId, todayIso) {
  const days = state.days || {}
  for (const date of Object.keys(days).sort().reverse()) {
    if (todayIso && date >= todayIso) continue // strictly before today
    const sess = days[date].workout?.session
    if (!sess || sess.status !== 'done') continue
    if (sess.phase === 'deload' || sess.phase === 'intensify') continue
    const ex = sess.exercises?.find((e) => e.id === exId)
    const bw = EXERCISES[exId]?.bodyweight
    const exRir = Number.isFinite(ex?.rir) ? ex.rir : null
    const sets = (ex?.sets || [])
      .filter((s) => s.reps > 0 && (bw || s.weight > 0))
      .map((s) => ({ weight: s.weight, reps: s.reps, rir: Number.isFinite(s.rir) ? s.rir : exRir }))
    if (sets.length) return { date, sets }
  }
  return null
}

// The target to put in front of the user for an exercise this session. Double
// progression: add a rep until repHigh across the board, then +inc lb, reset to
// repLow. No history => blank weight, scaffold reps, a first-time note.
export function targetFor(state, exId, todayIso, phase = null) {
  const ex = EXERCISES[exId]
  const last = lastPerformed(state, exId, todayIso) // [{weight,reps,rir}] or null
  // One brain for the decision: the centralized double-progression engine reads
  // ALL working sets + their RIR (not just the top set) and returns the move.
  const rx = prescriptionFor(ex)
  const rec = recommendProgression(last || [], rx)
  let std
  if (rec.action === 'insufficient') {
    std = { weight: ex.bodyweight ? 0 : null, reps: ex.repLow, sets: ex.sets, first: true, note: rec.message }
  } else {
    std = { weight: rec.weight, reps: rec.reps, sets: ex.sets, note: rec.message, action: rec.action }
  }
  return phase ? applyPhaseTarget(ex, std, phase) : std
}

const roundTo5 = (w) => (w == null ? null : Math.max(0, Math.round(w / 5) * 5))

// Reshape the standard double-progression target for the week's intent. Heavy
// weeks drop compounds to 4–6 reps and add a load increment; deload weeks cut to
// ~65% load with a set fewer. Build weeks pass straight through.
function applyPhaseTarget(ex, std, phase) {
  if (phase.deload) {
    const w = std.weight != null ? roundTo5(std.weight * 0.65) : null
    const sets = Math.max(2, ex.sets - 1)
    return { ...std, weight: w, reps: ex.repLow, sets, deload: true,
      note: w != null
        ? `Deload — about ${w} lb for ${ex.repLow} smooth reps, 3–4 left in reserve. Recover, don't grind.`
        : 'Deload week — keep it light and clean, plenty left in the tank.' }
  }
  if (phase.heavy) {
    const isComp = ex.role === 'compound'
    const repLow = isComp ? 4 : Math.max(6, ex.repLow - 2)
    const repHigh = isComp ? 6 : Math.max(8, ex.repHigh - 3)
    const w = (std.weight != null && isComp) ? std.weight + ex.inc : std.weight
    return { ...std, weight: w, reps: repLow, repLow, repHigh, heavy: true,
      note: std.first
        ? `Heavy week — work in ${repLow}–${repHigh} reps. Pick a weight that's hard but clean.`
        : (w != null
          ? `Heavy week — ${repLow}–${repHigh} reps${isComp ? ` around ${w} lb` : ''}. Add load, 1–2 in reserve.`
          : `Heavy week — ${repLow}–${repHigh} reps, heavier than usual.`) }
  }
  return std // accumulate / progress = standard double progression
}

// Pre-fill the set scaffold: replay last time's warm-up ramp on the lower sets,
// and put the progression target on the TOP set — so the session "builds up to the
// new max." The top target is double progression: +1 rep at the same weight until
// the rep cap, then +inc lb reset to the bottom (i.e. new max reps at last max
// weight, or a new max weight). Deload/heavy weeks use the phase weight on every
// set instead of a ramp.
export function prefillSets(state, exId, todayIso, target, phase) {
  const n = target.sets || 3
  if (phase && (phase.deload || phase.heavy)) {
    return Array.from({ length: n }, () => ({ weight: target.weight, reps: null, rir: null, done: false }))
  }
  const prev = lastPerformed(state, exId, todayIso) // ascending ramp from last time
  return Array.from({ length: n }, (_, i) => {
    const isTop = i === n - 1
    const w = isTop
      ? target.weight // top set chases the new max (weight or +rep)
      : (prev && prev.length ? (prev[i]?.weight ?? prev[prev.length - 1].weight) : target.weight)
    return { weight: w, reps: null, rir: null, done: false }
  })
}

// ---- recovery auto-regulation ----------------------------------------------

// When sleep has been genuinely poor (recoveryState 'reduce'), the session eases
// off instead of demanding a PR: hold last time's top set rather than chasing +1
// rep / +load. Training hard through a recovery hole stalls progress or gets you
// hurt. First-time lifts and deload weeks pass through untouched.
function easeTarget(state, exId, todayIso, target) {
  if (target.first || target.deload) return target
  const meta = EXERCISES[exId]
  const last = lastPerformed(state, exId, todayIso)
  if (!last || !last.length) {
    return { ...target, hold: true, note: 'Recovery is down — keep this easy and clean, leave 2–3 reps in reserve. Hold, don\'t push.' }
  }
  const top = last.reduce((a, b) => (((b.weight || 0) > (a.weight || 0)) || ((b.weight || 0) === (a.weight || 0) && (b.reps || 0) > (a.reps || 0)) ? b : a))
  const w = top.weight || target.weight
  const reps = Math.max(meta.repLow, top.reps || meta.repLow)
  const loadNote = meta.bodyweight ? (top.weight ? ` +${top.weight} lb` : '') : `${w ? ` at ${w} lb` : ''}`
  return { ...target, weight: w, reps, hold: true,
    note: `Recovery's down after some poor sleep — repeat last time (${reps} reps${loadNote}) cleanly instead of chasing a PR. Protect the session; the progression waits for a rested week.` }
}

// The eased effort/RIR intent for a strained week — more in reserve, no grinding.
const EASE_EFFORT = { rirTarget: '2–3', short: 'Recover', line: 'Recovery is down after some short or broken nights — leave 2–3 reps in reserve, hold your weights, and don\'t grind a single rep. Auto-regulating like this is how you keep progressing instead of digging a deeper hole.' }

// ---- session assembly -------------------------------------------------------

// Build the full authoritative session for the day. Returns either a rest
// recommendation or { dayType, emphasis, warmup[], exercises[], cooldown[], reason }.
// `exercises` carry their double-progression target pre-filled.
export function buildSession(state, todayIso, opts = {}) {
  // A pre-scheduled, not-yet-started session (e.g. a manually scheduled Arm Day)
  // is surfaced as today's session until it's started. A swap/force bypasses it so
  // the user can still deviate.
  if (!opts.dayType && !opts.force) {
    const sched = state.days?.[todayIso]?.workout?.session
    if (sched && sched.status === 'scheduled') return sched
  }
  const decision = decideDayType(state, todayIso)
  // opts.dayType = a user swap (e.g. legs → push for time); it overrides the call.
  if (decision.rest && !opts.force && !opts.dayType) return { dayType: 'rest', reason: decision.reason }

  // Rest was recommended but the user chose to train anyway → run the next
  // rotation day regardless.
  let dayType = opts.dayType || decision.dayType
  const hist = liftingHistory(state, todayIso)
  if (!opts.dayType && decision.rest) {
    const types = PPL
    const lastTyped = [...hist].reverse().find((h) => h.day)
    dayType = lastTyped ? rotationNext(hist, todayIso, types) : types[0]
  }
  const swapped = !!opts.dayType && opts.dayType !== decision.dayType
  const plan = DAY_PLAN[dayType]
  // Program: build from the fixed weekly-schedule template (explicit exercise list)
  // rather than the rotation's day-plan. Periodization waves still drive the numbers.
  const sessKey = opts.sessionKey || (!opts.dayType ? decision.sessionKey : null)
  const tpl = sessKey ? templateFor(sessKey) : null
  const useTemplate = !!tpl && tpl.kind === 'lift'
  const emphasis = useTemplate ? null : pickEmphasis(state, todayIso, dayType)
  const phase = trainingPhase(state, todayIso) // this week's strategic intent

  // Recovery auto-regulation: multiple poor/short nights → ease off (hold instead
  // of PR, trim an accessory set, raise the reps-in-reserve). Never on a deload
  // week (already light). A single off night does NOT trigger this.
  const recovery = state.profile ? recoveryState(state, todayIso, state.profile) : { level: 'ok' }
  const easeOff = recovery.level === 'reduce' && !phase.deload

  // Exercise list: the template's explicit list on the program, else the rotation's
  // core lifts plus any emphasis isolation (deduped).
  let ids
  if (useTemplate) {
    ids = [...tpl.exercises]
  } else {
    ids = [...plan.core]
    for (const exId of plan.emphasisPool[emphasis] || []) {
      if (!ids.includes(exId)) ids.push(exId)
    }
  }

  const exercises = ids.map((id) => {
    const meta = EXERCISES[id]
    let target = targetFor(state, id, todayIso, phase)
    if (easeOff) target = easeTarget(state, id, todayIso, target)
    const rx = prescriptionFor(meta, { repLow: target.repLow, repHigh: target.repHigh, sets: target.sets })
    const ex = {
      id, name: meta.name, muscle: meta.muscle, role: meta.role, db: !!meta.db, bodyweight: !!meta.bodyweight,
      // rep range shown reflects the phase (heavy week => low reps)
      repLow: target.repLow ?? meta.repLow, repHigh: target.repHigh ?? meta.repHigh, inc: meta.inc,
      // per-exercise prescription: target RIR band + recommended rest (role-based)
      rirMin: rx.rirMin, rirMax: rx.rirMax, restSec: rx.restSec,
      emphasized: (meta.emph || []).includes(emphasis),
      cue: cueFor(id), rir: null, // form/intent cue + reps-in-reserve (effort)
      target,
      // pre-fill each set with last time's weight for that set (your ramp), so you
      // repeat/nudge rather than re-enter; the target note carries the progression.
      sets: prefillSets(state, id, todayIso, target, phase),
    }
    // Ease-off: trim ONE set from accessory isolation work (min 2) — cut volume
    // where it costs least, keep the compounds intact.
    if (easeOff && meta.role === 'isolation' && ex.sets.length > 2) ex.sets.pop()
    return ex
  })

  // Conservative lower-body ramp: the owner hasn't trained legs consistently, so the
  // first two program weeks run lower days at reduced volume (one fewer set each).
  const progStart = state.profile?.program?.start
  const earlyLegs = useTemplate && tpl.dayType === 'lower' && progStart && daysBetween(progStart, todayIso) < 14
  if (earlyLegs) {
    for (const ex of exercises) { if (ex.sets.length > 2) ex.sets.pop() }
  }

  // Make-up for owed (skipped) sessions: harder next lift — add a set to each
  // core lift to win back the missed stimulus. Not on a deload week (recovery), and
  // not while auto-regulating a recovery hole (don't pile on when you're fried).
  const makeup = gymMakeup(state, todayIso)
  if (!useTemplate && makeup.debt > 0 && makeup.extraSets > 0 && !phase.deload && !easeOff) {
    for (const ex of exercises) {
      if (!plan.core.includes(ex.id) || !ex.sets?.length) continue
      const last = ex.sets[ex.sets.length - 1]
      for (let k = 0; k < makeup.extraSets; k++) ex.sets.push({ ...last, done: false })
    }
  }

  // Phase intensity step-up (Phase 2+): heavier weeks demand more. On non-deload,
  // non-recovery weeks, add a set to each compound and mark the final isolation a
  // finisher (last set to failure + a drop set). Phase 1 is a no-op (0 sets, no
  // finisher). Deload/ease-off weeks are exempt — never pile on when recovering.
  const intensity = phaseIntensity(state.profile)
  if (!useTemplate && !phase.deload && !easeOff) {
    if (intensity.extraCompoundSets > 0) {
      for (const ex of exercises) {
        if (ex.role !== 'compound' || !ex.sets?.length) continue
        const last = ex.sets[ex.sets.length - 1]
        for (let k = 0; k < intensity.extraCompoundSets; k++) ex.sets.push({ ...last, done: false })
      }
    }
    if (intensity.finisher) {
      const fin = [...exercises].reverse().find((ex) => ex.role === 'isolation') || exercises[exercises.length - 1]
      if (fin) {
        fin.finisher = true
        fin.finisherNote = 'Finisher — take the last set to failure, drop the weight ~20% and squeeze out as many clean reps as you can. This is where the extra growth is bought.'
      }
    }
  }

  // Effort intent: eased on a recovery hole, else the week's effort — tightened by
  // the phase intensity on ordinary weeks (Phase 2 pushes closer to failure). Heavy
  // and deload weeks keep their own prescribed effort.
  let effort = easeOff ? EASE_EFFORT : weekEffort(phase)
  if (!easeOff && !phase.deload && !phase.heavy && Number(intensity.rirTarget) <= 1) {
    effort = { ...effort, rirTarget: intensity.rirTarget,
      line: `${effort.line} Phase 2: push each working set to about ${intensity.rirTarget} in reserve — stop only when the next rep would break form.` }
  }

  // Core priority block: abs are trained deliberately, not tacked on at the end.
  // One anterior + one rotation move, progressed like a main lift. Placed FIRST
  // on push/pull/upper; on leg/lower days it slots in right after the primary
  // heavy lift so the squat/deadlift keeps a fresh, strong brace.
  const coreIds = useTemplate ? tpl.core : pickCore(hist.length)
  const coreExercises = coreIds.map((id) => {
    const meta = EXERCISES[id]
    let target = targetFor(state, id, todayIso, phase)
    if (easeOff) target = easeTarget(state, id, todayIso, target)
    return {
      id, name: meta.name, muscle: meta.muscle, role: meta.role, db: !!meta.db, bodyweight: !!meta.bodyweight,
      repLow: target.repLow ?? meta.repLow, repHigh: target.repHigh ?? meta.repHigh, inc: meta.inc,
      emphasized: false, focus: true, cue: cueFor(id), rir: null, target,
      sets: prefillSets(state, id, todayIso, target, phase),
    }
  })
  const legDay = dayType === 'legs' || dayType === 'lower'
  exercises.splice(legDay ? 1 : 0, 0, ...coreExercises)

  return {
    coreFocus: { placement: legDay ? 'after' : 'first' },
    coreLine: legDay
      ? 'Core is a priority now — it runs right after your first big lift, while you\'re still fresh, so the heavy work keeps a strong brace.'
      : 'Core is a priority now — it runs first, before anything else, so it\'s trained fresh instead of half-assed at the end.',
    makeup: (!useTemplate && makeup.debt > 0) ? { owed: makeup.debt, extraSets: makeup.extraSets } : null,
    dayType, emphasis,
    label: useTemplate ? tpl.label : plan.label,
    sessionKey: sessKey || null, scheduled: !!decision.scheduled,
    morningCardioMin: useTemplate ? (tpl.morningCardioMin || null) : null,
    // periodization stamp — persisted on the session, drives the off-ledger skip
    phase: phase.key, phaseLabel: phase.label, phaseShort: phase.short, phaseLine: phase.line,
    deload: phase.deload, heavy: phase.heavy, effort,
    // Recovery auto-regulation stamp — drives the eased targets + the gate copy.
    recovery: easeOff ? { eased: true, poorNights: recovery.poorNights, avg: recovery.avg } : null,
    weekNumber: phase.weekNumber, totalWeeks: phase.totalWeeks, blockNumber: phase.blockNumber,
    swapped, swappedFrom: swapped ? decision.dayType : null,
    reason: (swapped
      ? `Swapped to ${plan.label} for today — ${DAY_PLAN[decision.dayType].label} is owed and waiting for you next time.`
      : (decision.rest && !useTemplate ? `Rest was the call, but you're training — so it's ${plan.label}, next in the rotation.` : decision.reason))
      + (!useTemplate && makeup.debt > 0 && !phase.deload && !easeOff ? ` Making up ${makeup.debt} skipped session${makeup.debt > 1 ? 's' : ''}: one extra set on the main lifts.` : '')
      + (earlyLegs ? ' First two weeks back on legs — volume is pulled back a set per move and loads stay conservative. Leave 2–3 reps in reserve; soreness, not strain.' : '')
      + (easeOff ? ` Sleep's been thin (${recovery.poorNights >= 2 ? `${recovery.poorNights} rough nights` : 'short nights'}), so today auto-regulates: hold your weights, trim a little accessory volume, and leave more in the tank. Protect the progress instead of grinding.` : ''),
    emphasisReason: emphasis ? `Extra focus on ${labelFor(emphasis)} — it's lagging and fits ${plan.label.toLowerCase()} day.` : null,
    warmup: WARMUPS[dayType],
    exercises,
    cooldown: COOLDOWNS[dayType],
  }
}

function labelFor(part) {
  return { 'side-delts': 'side delts', 'rear-delts': 'rear delts', 'lower-back': 'lower back', lats: 'lats / back width' }[part] || part
}

// A manually scheduled "Arm Day" — a fixed, not-started session carrying the exact
// exercises / sets / rep-ranges / RIR requested. The per-exercise targets live on
// the session object (independent of the exercises' default ranges), so reused ids
// keep their identity while carrying this day's prescription. Weight is pulled from
// real logged history where it exists, else left blank — never fabricated.
// status:'scheduled' marks it not-started; buildSession surfaces it and the gate's
// Start button flips it to 'active'. The target RIR (1–2) rides on the session
// effort line + each exercise note; actual RIR is logged per set as usual.
// Per-exercise prescription — the editable source of truth for how each lift is
// run: working sets, rep window, target reps-in-reserve band, recommended rest,
// and the load increment. NOT hardcoded globally: each exercise carries its own.
const ARM_DAY_PLAN = [
  { id: 'db_curl', sets: 3, repLow: 8, repHigh: 12, rirMin: 1, rirMax: 2, restSec: 120 },          // Incline DB Curls — Biceps
  { id: 'preacher_curl', sets: 3, repLow: 10, repHigh: 15, rirMin: 1, rirMax: 2, restSec: 120 },   // Preacher Curls — Biceps
  { id: 'overhead_ext', sets: 3, repLow: 10, repHigh: 15, rirMin: 1, rirMax: 2, restSec: 105 },    // Overhead Cable Ext — Triceps
  { id: 'triceps_pushdown', sets: 3, repLow: 8, repHigh: 12, rirMin: 1, rirMax: 2, restSec: 105 }, // Triceps Pushdowns — Triceps
  { id: 'reverse_curl', sets: 2, repLow: 10, repHigh: 15, rirMin: 1, rirMax: 2, restSec: 90 },     // Reverse EZ-Bar Curls — Forearms
  { id: 'wrist_curl', sets: 2, repLow: 12, repHigh: 20, rirMin: 1, rirMax: 2, restSec: 75 },       // Wrist Curls — Forearms
]
export function buildArmDaySession(state, dateIso) {
  const exercises = ARM_DAY_PLAN.map((spec) => {
    const meta = EXERCISES[spec.id]
    // Real history-derived weight if this lift has been logged before, else blank.
    const hist = targetFor(state, spec.id, dateIso, null)
    const weight = hist && !hist.first && hist.weight != null ? hist.weight : null
    const note = `${spec.repLow}–${spec.repHigh} reps per set at about ${spec.rirMin}–${spec.rirMax} reps in reserve. Hold the weight and work toward ${spec.repHigh}; once every set reaches ${spec.repHigh} at ${spec.rirMin}–${spec.rirMax} RIR with clean form, add the smallest increment and build back up from ${spec.repLow}. If you can't make ${spec.repLow} at that effort, drop the weight.`
    const prescription = { sets: spec.sets, repLow: spec.repLow, repHigh: spec.repHigh, rirMin: spec.rirMin, rirMax: spec.rirMax, restSec: spec.restSec, inc: meta.inc }
    return {
      id: spec.id, name: meta.name, muscle: meta.muscle, role: meta.role, db: !!meta.db, bodyweight: !!meta.bodyweight,
      repLow: spec.repLow, repHigh: spec.repHigh, inc: meta.inc,
      rirMin: spec.rirMin, rirMax: spec.rirMax, restSec: spec.restSec, prescription,
      emphasized: false, cue: cueFor(spec.id), rir: null,
      target: { weight, reps: spec.repLow, sets: spec.sets, repLow: spec.repLow, repHigh: spec.repHigh, rirMin: spec.rirMin, rirMax: spec.rirMax, first: weight == null, note },
      sets: Array.from({ length: spec.sets }, () => ({ weight, reps: null, rir: null, done: false })),
    }
  })
  return {
    dayType: 'arms', label: 'Arm Day', name: 'Arm Day — Biceps, Triceps & Forearms',
    status: 'scheduled', armScheduled: true, did: false, cursor: 0,
    emphasis: null, coreFocus: null, coreLine: null, makeup: null,
    phase: null, phaseLabel: null, phaseShort: null, phaseLine: null, deload: false, heavy: false,
    effort: { short: 'Hypertrophy', rirTarget: '1–2', line: 'Take every working set to about 1–2 reps in reserve — stop when one or two clean reps remain with good form.' },
    recovery: null, swapped: false, swappedFrom: null, emphasisReason: null,
    reason: 'Arm day — biceps, triceps and forearms, scheduled for today. Double progression: hold the weight, climb to the top of each rep range at 1–2 reps in reserve, then add the smallest increment and start again near the bottom.',
    warmup: WARMUPS.upper, cooldown: COOLDOWNS.upper,
    exercises,
  }
}

// Day-types you can swap today's session to: the other rotation days whose muscles
// are recovered (not trained yesterday), each with its estimated minutes so you can
// pick the shorter one when time's tight.
export function swapOptions(state, todayIso, currentDayType) {
  const hist = liftingHistory(state, todayIso)
  const out = []
  for (const dt of SWAP_TYPES) {
    if (dt === currentDayType) continue
    if (!isRecovered(hist, dt, todayIso)) continue // muscles not recovered → don't offer
    const est = estimateSessionMinutes(buildSession(state, todayIso, { dayType: dt, force: true }))
    out.push({ dayType: dt, label: DAY_PLAN[dt].label, estMin: est })
  }
  return out.sort((a, b) => a.estMin - b.estMin) // shortest first (time-pressed pick)
}

// ---- in-the-moment coaching: form/intent cues (hypertrophy focus) -----------
const CUES = {
  bench_press: 'Blades pinned, slow to the chest, drive through the chest — not the shoulders.',
  incline_db_press: 'Stretch at the bottom, press up and slightly in, squeeze the upper chest.',
  shoulder_press: 'Brace your core, press without flaring, stop just short of lockout.',
  lateral_raise: 'Lead with the elbows, no swing — slow up, slower down. Side delts do the work.',
  cable_fly: 'Soft elbows, deep stretch, then hug the rep and squeeze the chest together.',
  triceps_pushdown: 'Elbows pinned to your sides, full lockout, control the way back up.',
  overhead_ext: 'Elbows tight, deep stretch behind the head, drive to lockout.',
  pull_up: 'Dead hang, pull the elbows down to your ribs and lead with the chest until your chin clears the bar, then lower all the way under control.',
  lat_pulldown: 'Drive elbows down and back to the upper chest — feel the lats, not the arms.',
  barbell_row: 'Hinge, flat back, pull to the belt, squeeze the shoulder blades.',
  seated_row: 'Chest up, pull to the stomach, control the stretch forward. Width is in the lats.',
  rear_delt_fly: 'Slight bend, lead with the pinkies, squeeze the rear delts — no momentum.',
  face_pull: 'Pull to your eyes, rotate the wrists out, hold the squeeze a beat.',
  shrug: 'Straight up to the ears, pause at the top, slow down. No rolling.',
  db_curl: 'Elbows still, turn the pinky up as you curl, full squeeze, slow negative.',
  preacher_curl: 'Upper arms flat on the pad, no swing — curl from a full stretch to a hard squeeze, control the way down.',
  reverse_curl: 'Overhand grip, wrists straight and locked, curl from the elbows — lighter than a normal curl, that is expected.',
  hammer_curl: 'Neutral grip, no swing — control both directions. Hits the forearm too.',
  wrist_curl: 'Slow, full range off the bench, squeeze the forearm at the top.',
  back_ext: 'Hinge from the hips, squeeze glutes and lower back at the top — don\'t overextend.',
  squat: 'Brace hard, sit between the hips, drive the floor away, full depth.',
  rdl: 'Soft knees, push the hips back, feel the hamstring stretch, drive the hips through.',
  hip_thrust: 'Chin tucked, drive through the heels, squeeze the glutes hard at the top.',
  leg_press: 'Controlled depth, push through mid-foot, no lockout slam.',
  leg_curl: 'Squeeze the hamstrings, slow the negative, full range.',
  leg_ext: 'Pause and squeeze the quads at the top, control it down.',
  cable_kickback: 'Squeeze the glute at the top, no lower-back arch, slow return.',
  calf_raise: 'Full stretch at the bottom, big squeeze at the top, pause both ends.',
  tib_raise: 'Pull the toes up hard, control down — protects your knees and shins.',
  cable_crunch: 'Round the spine down and crunch with the abs — not the hips. Squeeze hard, resist the way up.',
  hanging_leg_raise: 'Tilt the pelvis first, lift with the lower abs, no swinging. Control all the way down.',
  weighted_situp: 'Curl up one vertebra at a time, weight to the chest, lower slow and controlled.',
  ab_wheel: 'Ribs down, brace hard, roll out only as far as you can keep the low back flat.',
  cable_woodchop: 'Pivot from the trunk — the arms just follow. Rotate with control, fight the return.',
  pallof_press: 'Brace and press straight out; resist the cable trying to twist you. Pure anti-rotation.',
  crunch: 'Hands light by the ears, curl the shoulder blades off the floor, squeeze the abs, lower slow. A small range is plenty.',
  reverse_crunch: 'Knees over the hips, curl the hips up toward the ribs — the lift comes from the lower abs, no swinging.',
  dead_bug: 'Press the low back flat to the floor. Slowly lower an opposite arm and leg, keep it braced, then switch.',
  lying_leg_raise: 'Knees bent to start (straighten as you get stronger). Lower slowly, stop before the low back arches, lift back up.',
  glute_bridge: 'Feet flat, drive through the heels, squeeze the glutes up, brace the abs at the top, lower slow.',
  bird_dog: 'On all fours, reach an opposite arm and leg out long and level. Pause, return with control, keep the hips square.',
  bicycle_crunch: 'Slow and controlled — opposite elbow toward opposite knee, extend the other leg. Twist from the trunk, not the neck.',
}
export function cueFor(exId) { return CUES[exId] || 'Controlled tempo, full range, squeeze at the top.' }

// ---- full form guide: a trainer's walkthrough per lift ----------------------
// setup = getting into position; steps = the rep in order; breathe = the breath
// pattern; avoid = the common mistakes; feel = where it should be felt. Kept out
// of the persisted session (looked up by id at render) so it never bloats storage.
const COACHING = {
  bench_press: {
    setup: ['Lie back with your eyes under the bar. Pull your shoulder blades down and together and pin them there — a small arch in the low back is fine.', 'Grip a touch wider than shoulder-width. Plant both feet flat and screw them into the floor.'],
    steps: ['Unrack and hold the bar straight over your shoulders, arms locked.', 'Lower under control to the lower-chest line — about 2 seconds down, elbows tucked to roughly 45°, not flared wide.', 'Touch the chest lightly with no bounce, then drive the bar up and slightly back toward your face.', 'Push your feet into the floor as you press. Stop just short of locking out to keep the chest loaded.'],
    breathe: 'Big breath and brace at the top, hold it through the descent and the sticking point, exhale as you near lockout.',
    avoid: ['Bouncing the bar off your chest', 'Elbows flaring straight out to the sides', 'Hips lifting off the bench', 'Cutting the rep short — touch the chest every time'],
    feel: 'Chest and triceps under load, not the front of the shoulders.',
  },
  incline_db_press: {
    setup: ['Set the bench to about 30°. Sit back and kick the dumbbells up to your shoulders with a knee.', 'Blades pinned back and down, feet flat, dumbbells stacked over the lower chest.'],
    steps: ['Press up and slightly together until the arms are nearly straight — keep a hair of bend.', 'Lower slowly for 2–3 seconds until you feel a deep stretch across the upper chest, elbows at ~45°.', 'Drive back up on the same path and squeeze the upper chest at the top.'],
    breathe: 'Inhale on the way down, exhale as you press up.',
    avoid: ['Clashing the dumbbells at the top', 'Letting elbows drift below the bench into a painful stretch', 'Turning it into a shoulder press by leaning the bench too upright'],
    feel: 'A stretch and squeeze in the upper chest, near the collarbone.',
  },
  shoulder_press: {
    setup: ['Sit tall with back support, dumbbells at shoulder height, palms forward.', 'Brace your abs and keep the ribs down — no big arch.'],
    steps: ['Press straight up and slightly in until the arms are almost locked.', 'Stop just short of lockout, then lower under control to ear/chin height.', 'Keep the elbows slightly in front of the body, not flared behind.'],
    breathe: 'Breath and brace before pressing, exhale near the top.',
    avoid: ['Arching the low back to cheat the weight up', 'Flaring elbows straight out', 'Bouncing out of the bottom'],
    feel: 'Shoulders doing the work, triceps finishing the press.',
  },
  pull_up: {
    setup: ['Grip the bar slightly wider than shoulder-width, palms facing away. Start from a full dead hang, arms straight.', 'Pull your shoulder blades down and set your core — no loose swinging.'],
    steps: ['Drive your elbows down toward your ribs and pull your chest up to the bar — think of pulling the bar down to you.', 'Get your chin clearly over the bar, then lower all the way back to a full dead hang under control.', 'No kipping or swinging — every rep starts from a dead stop.'],
    breathe: 'Exhale as you pull up, inhale as you lower.',
    avoid: ['Kipping / swinging the legs for momentum', 'Half reps — chin must clear the bar and arms must straighten at the bottom', 'Shrugging the shoulders up instead of pulling them down'],
    feel: 'The lats and mid-back doing the work, biceps assisting.',
    cant: 'Can\'t do full reps yet? Build them: 3–4 slow negatives (jump up, lower for 3–5 seconds), or band-assisted / lat-pulldown reps. Reps come fast.',
  },
  lat_pulldown: {
    setup: ['Set the thigh pad snug. Grip a bit wider than shoulders, palms forward.', 'Sit tall, chest up, take a small backward lean and hold it.'],
    steps: ['Start by pulling your shoulder blades down — think "put them in your back pockets".', 'Drive the elbows down and toward your ribs until the bar reaches your upper chest.', 'Squeeze the lats for a beat, then control the bar all the way up until the lats fully stretch.'],
    breathe: 'Exhale as you pull down, inhale on the way up.',
    avoid: ['Yanking with the arms and swinging the torso', 'Not letting the weight stretch you at the top', 'Pulling the bar behind the neck'],
    feel: 'The lats (sides of your back), not the biceps.',
  },
  barbell_row: {
    setup: ['Hinge at the hips to about 45°, flat back, bar hanging under the shoulders.', 'Grip just outside the knees, brace hard, chin neutral.'],
    steps: ['Pull the bar to your lower ribs / belt line by driving the elbows back.', 'Squeeze the shoulder blades together at the top.', 'Lower under control to a full stretch without rounding the back.'],
    breathe: 'Brace at the bottom, exhale as you finish the pull.',
    avoid: ['Standing up / using the low back to heave the weight', 'Rounding the spine', 'Shrugging instead of rowing'],
    feel: 'Mid-back and lats squeezing, low back steady and braced.',
  },
  seated_row: {
    setup: ['Feet planted, soft knees, sit tall holding the handle with arms extended.', 'Chest up, shoulders down, small forward lean to load the stretch.'],
    steps: ['Pull the handle to your stomach, driving the elbows straight back close to your sides.', 'Squeeze the mid-back at the end, then control the handle forward to a full stretch.'],
    breathe: 'Exhale as you pull, inhale on the stretch.',
    avoid: ['Rowing with a rounded back', 'Jerking the torso back and forth', 'Cutting the stretch short'],
    feel: 'The width of your back working, not just the arms.',
  },
  squat: {
    setup: ['Bar on your upper back (not the neck), hands pulling it tight. Step out into a shoulder-width stance, toes slightly out.', 'Take a big breath into your belly and brace like you\'re about to be punched.'],
    steps: ['Break at the hips and knees together, sitting down between your hips.', 'Descend under control to at least parallel — hip crease below the knee if mobility allows.', 'Keep the knees tracking over the toes and the chest up.', 'Drive the floor away and stand tall, keeping the brace until you\'re locked out.'],
    breathe: 'Breathe in and brace at the top, hold it all the way down and up, exhale at the top.',
    avoid: ['Knees caving inward', 'Heels lifting or shifting to the toes', 'Rounding the lower back at the bottom', 'Cutting depth short'],
    feel: 'Quads and glutes driving; the brace keeps your spine safe.',
  },
  rdl: {
    setup: ['Stand with the bar (or dumbbells) at your thighs, feet hip-width, soft knees.', 'Blades set, brace the abs, weight over mid-foot.'],
    steps: ['Push your hips straight back, letting the bar slide down your thighs.', 'Lower until you feel a strong hamstring stretch — usually mid-shin — keeping the back flat.', 'Drive the hips forward to stand, squeezing the glutes at the top. Don\'t lean back.'],
    breathe: 'Big breath at the top, hold through the rep, exhale at lockout.',
    avoid: ['Turning it into a squat by bending the knees too much', 'Rounding the back', 'Letting the bar drift away from the legs'],
    feel: 'A deep stretch in the hamstrings, glutes finishing the lift.',
  },
  leg_press: {
    setup: ['Feet mid-platform, shoulder-width, back and hips flat against the pads.', 'Release the safeties and hold the weight with legs nearly straight (knees soft).'],
    steps: ['Lower under control until your knees reach about 90° — no lower-back rounding off the seat.', 'Press through mid-foot back up, stopping just short of locking the knees.'],
    breathe: 'Inhale down, exhale as you press.',
    avoid: ['Letting the hips curl up off the seat at the bottom', 'Slamming into lockout', 'Bouncing out of the bottom'],
    feel: 'Quads and glutes; keep tension by not fully locking out.',
  },
  hip_thrust: {
    setup: ['Upper back on a bench, bar padded across the hips, feet flat and about shoulder-width.', 'Tuck the chin, ribs down, eyes forward.'],
    steps: ['Drive through your heels and push the hips up until the torso is parallel to the floor.', 'Squeeze the glutes hard at the top for a beat — don\'t hyperextend the low back.', 'Lower under control and repeat without resting the weight fully down.'],
    breathe: 'Exhale as you drive up, inhale on the way down.',
    avoid: ['Arching the low back instead of finishing with the glutes', 'Pushing through the toes', 'Short range at the top'],
    feel: 'Glutes doing all of it at the top.',
  },
  // --- beginner core (floor moves) ---
  crunch: {
    setup: ['Lie on your back, knees bent, feet flat. Hands light by your ears, elbows wide.'],
    steps: ['Curl your shoulder blades up off the floor by contracting the abs — a small range is plenty.', 'Pause and squeeze at the top, then lower slowly with control.'],
    breathe: 'Exhale as you curl up, inhale as you lower.',
    avoid: ['Yanking on your neck with your hands', 'Using momentum to bounce up', 'Coming all the way up (that\'s the hip flexors)'],
    feel: 'A hard squeeze in the top of the abs.',
  },
  reverse_crunch: {
    setup: ['Lie on your back, hands by your sides or under your hips, knees bent over your hips.'],
    steps: ['Curl your hips up toward your ribs, lifting the tailbone off the floor.', 'The lift is small and comes from the lower abs — no leg swing. Lower slowly.'],
    breathe: 'Exhale as you curl the hips up, inhale down.',
    avoid: ['Swinging the legs for momentum', 'Pushing off the floor with your hands', 'Rushing the lowering'],
    feel: 'The lower abs, below the belly button.',
  },
  dead_bug: {
    setup: ['Lie on your back, arms pointing straight up, knees bent 90° over the hips.', 'Press your lower back flat into the floor and keep it there the whole time.'],
    steps: ['Slowly lower one arm overhead and the opposite leg toward the floor.', 'Stop before your back arches, then return and switch sides. Slow and controlled.'],
    breathe: 'Exhale as you extend, inhale as you return.',
    avoid: ['Letting the lower back arch off the floor', 'Rushing — this is a slow control drill', 'Holding your breath'],
    feel: 'The deep abs bracing to keep your back flat.',
  },
  lying_leg_raise: {
    setup: ['Lie flat, hands under your glutes for support. Start with knees slightly bent (straighten them as you get stronger).'],
    steps: ['Raise your legs until they\'re vertical, keeping the low back pressed down.', 'Lower slowly and stop just before your back arches, then lift again.'],
    breathe: 'Exhale up, inhale down.',
    avoid: ['Letting the low back peel off the floor', 'Dropping the legs fast', 'Swinging'],
    feel: 'The lower abs; stop the range where your back would arch.',
  },
  glute_bridge: {
    setup: ['Lie on your back, knees bent, feet flat and hip-width, arms by your sides.'],
    steps: ['Drive through your heels and lift the hips until your body is a straight line from knees to shoulders.', 'Squeeze the glutes and brace the abs at the top, then lower with control.'],
    breathe: 'Exhale as you lift, inhale down.',
    avoid: ['Arching the low back instead of squeezing the glutes', 'Pushing through the toes', 'Bouncing'],
    feel: 'Glutes squeezing at the top, abs braced.',
  },
  bird_dog: {
    setup: ['On all fours, hands under shoulders, knees under hips, back flat and neutral.'],
    steps: ['Reach one arm forward and the opposite leg back until both are long and level with your torso.', 'Pause, keep the hips square (don\'t rotate), then return with control and switch sides.'],
    breathe: 'Exhale as you reach out, inhale as you return.',
    avoid: ['Letting the hips twist open', 'Arching or sagging the back', 'Rushing the reach'],
    feel: 'The core and glutes working to keep you steady.',
  },
  bicycle_crunch: {
    setup: ['Lie on your back, hands light by your ears, knees up over the hips.'],
    steps: ['Bring one elbow toward the opposite knee while extending the other leg out.', 'Switch sides in a slow, controlled pedal — twist from the trunk, not the neck.'],
    breathe: 'Exhale on each crunch, breathe steadily.',
    avoid: ['Going fast and losing control', 'Pulling on the neck', 'Not fully extending the straight leg'],
    feel: 'The abs and the obliques (sides) on each twist.',
  },
}
export function coachingFor(exId) { return COACHING[exId] || null }

// This week's effort intent, from the periodization phase — coaches how hard to
// push (reps in reserve) so the user trains by the block, not to failure daily.
export function weekEffort(phase) {
  if (!phase) return { rirTarget: '1–2', short: 'Build week', line: 'Leave 1–2 clean reps in the tank on your last set. You do not need to hit failure.' }
  if (phase.deload) return { rirTarget: '3–4', short: 'Deload', line: 'Deload — leave 3–4 reps in the tank on every set. Light and easy; this is where you recover and grow.' }
  if (phase.heavy) return { rirTarget: '1', short: 'Heavy week', line: 'Heavy week — fewer reps, more load. Push the last set to about 1 rep in reserve, but keep every rep clean. Never grind an ugly rep.' }
  return { rirTarget: '1–2', short: phase.short || 'Build week', line: 'Build week — beat last time by a rep or a little weight, and stop each set with 1–2 solid reps still in you. Failure is not the goal.' }
}

// ---- progress: recent completed sessions, for the "you're getting stronger" view --
export function recentSessions(state, limit = 6) {
  const days = state.days || {}
  const out = []
  for (const date of Object.keys(days).sort().reverse()) {
    const s = days[date].workout?.session
    if (!s || s.status !== 'done') continue
    let sets = 0, volume = 0, beaten = 0
    for (const e of s.exercises || []) {
      for (const st of e.sets || []) if (st.reps) { sets++; volume += (st.weight || 0) * st.reps }
      if (e.target && !e.target.first && e.sets?.some((st) => st.done && st.reps && st.reps >= e.target.reps && (st.weight || 0) >= (e.target.weight || 0))) beaten++
    }
    out.push({ date, label: s.label || s.dayType, sets, volume: Math.round(volume), beaten, minutes: s.completedTs && s.startedTs ? Math.round((s.completedTs - s.startedTs) / 60000) : null })
    if (out.length >= limit) break
  }
  return out
}

// ---- personal records: best set on each main lift ---------------------------

// The big movers we track PRs on (one hinge/squat/press/pull per pattern).
export const MAIN_LIFTS = ['bench_press', 'squat', 'rdl', 'shoulder_press', 'barbell_row', 'lat_pulldown']
// Epley estimated 1-rep max — used only to RANK sets (so 225×3 beats 185×8);
// the card still shows the literal best set.
const epley = (w, r) => (w || 0) * (1 + (r || 0) / 30)

// For each main lift: the best set ever logged (by e1RM), the first logged set,
// the date of the PR, session count, the heaviest weight ever loaded (for plate
// milestones), and the strength gained since the start. Lifts with no history are
// still returned (best: null) so the section is complete.
export function bestLifts(state) {
  const days = state.days || {}
  const dates = Object.keys(days).sort() // ascending → first seen is earliest
  return MAIN_LIFTS.map((id) => {
    const meta = EXERCISES[id]
    let best = null, first = null, sessions = 0, topWeight = 0
    for (const date of dates) {
      const ex = days[date].workout?.session?.exercises?.find((e) => e.id === id)
      const sets = (ex?.sets || []).filter((s) => s.reps > 0 && s.weight > 0)
      if (!sets.length) continue
      sessions++
      let top = null
      for (const s of sets) {
        if (s.weight > topWeight) topWeight = s.weight
        const e = epley(s.weight, s.reps)
        if (!top || e > top.e1rm) top = { weight: s.weight, reps: s.reps, e1rm: e, date }
      }
      if (!first) first = top
      if (!best || top.e1rm > best.e1rm) best = top
    }
    return {
      id, name: meta.name, day: meta.day, muscle: meta.muscle, db: !!meta.db,
      best, first, sessions, topWeight,
      trend: best && first ? Math.round(best.e1rm - first.e1rm) : 0,
    }
  })
}

// ---- strength milestones (measured against top weight loaded) ----------------
// Barbell lifts use plate landmarks (45 lb plates on a 45 lb bar → 135/225/315/405);
// the DB press and cable pulldown use round-number weight targets instead.
export const LIFT_MILESTONES = {
  bench_press: [95, 135, 185, 225, 275, 315],
  squat: [95, 135, 185, 225, 315, 405],
  rdl: [135, 185, 225, 315, 405, 495],
  barbell_row: [95, 135, 185, 225, 275],
  shoulder_press: [25, 35, 45, 55, 70, 85],
  lat_pulldown: [90, 120, 150, 180, 210, 240],
}
const BARBELL_LIFTS = new Set(['bench_press', 'squat', 'rdl', 'barbell_row'])
// "1 plate", "2 plates"… only for barbell lifts where (w−45) is a clean multiple of 90.
export function plateLabel(id, w) {
  if (!BARBELL_LIFTS.has(id)) return null
  const p = (w - 45) / 90
  return Number.isInteger(p) && p >= 1 ? `${p} plate${p > 1 ? 's' : ''}` : null
}
// Progress toward the next milestone, given the heaviest weight loaded so far.
export function liftProgress(id, topWeight = 0) {
  const ladder = LIFT_MILESTONES[id] || []
  const tw = topWeight || 0
  const passed = ladder.filter((w) => tw >= w)
  const next = ladder.find((w) => tw < w) ?? null
  const base = passed.length ? passed[passed.length - 1] : 0
  const frac = next ? Math.max(0, Math.min(1, (tw - base) / (next - base))) : 1
  return { ladder, passed, next, base, frac, maxed: next == null }
}

// Rough wall-clock for a built session, in minutes: warm-up + working sets
// (compounds cost more per set for the heavier rest) + cooldown stretches.
// This is what makes a leg day "know" it needs ~an hour and a push day less.
export function estimateSessionMinutes(session) {
  const WARMUP = 8
  let work = 0
  for (const e of session.exercises || []) {
    const perSet = e.role === 'compound' ? 3 : 2
    work += (e.sets?.length || 0) * perSet
  }
  const cooldown = (session.cooldown?.length || 0) * 2
  return Math.round(WARMUP + work + cooldown)
}

// ---- the evening triage: walk or lift? --------------------------------------

// How many days THIS week already cleared the step target — a consistency read.
function stepDaysThisWeek(state, todayIso, stepTarget) {
  const days = state.days || {}
  const wk = weekKey(todayIso)
  let n = 0
  for (const date of Object.keys(days)) {
    if (date > todayIso || weekKey(date) !== wk) continue
    if (stepsHit(days[date], stepTarget)) n++
  }
  return n
}

// Today's diet adherence from logged meals. 'on'/'off' = on-plan/off-plan;
// null = unlogged. offPlan => the deficit needs the walk more tonight.
function dietToday(day) {
  const m = day.meals || {}
  const vals = ['breakfast', 'lunch', 'dinner'].map((k) => m[k])
  const off = vals.filter((v) => v === 'off').length
  const on = vals.filter((v) => v === 'on').length
  return { dinnerLogged: m.dinner != null, off, on, offPlan: off > 0 && off >= on, onPlan: on > 0 && off === 0 }
}

// Protein advisory vs the daily target — null if unlogged, so we never nag blind.
function proteinNote(state, day) {
  const target = state.profile?.proteinTarget || 150
  const p = day.nutrition?.protein
  if (p == null) return null
  return p >= target ? `Protein's in (${p}g) — recovery's covered.`
    : `Protein's at ${p}g of ${target}g — close that tonight so the work recovers.`
}

// Answer the recurring question: it's evening, steps are short — do I walk to
// close them, or skip them and lift? Decided from the WHOLE week, not just today.
// Returns { focus:'train'|'walk'|'both'|'done', headline, support }.
//   - Lifts are recovery-gated and time-sensitive: a session skipped tonight is
//     gone. Steps are fungible: a low day is recoverable tomorrow. So on a
//     training day the lift wins; steps are the move only on rest days or once
//     the weekly lift target is already banked.
export function decideEveningPriority(state, todayIso, hour, minute = 0) {
  const profile = state.profile || {}
  const stepTarget = profile.stepTarget || 10000
  const liftTarget = profile.gymTargetPerWeek || 3
  const day = state.days?.[todayIso] || {}
  const stepsShort = !stepsHit(day, stepTarget) // binary: hit your 10k or not
  const trainedToday = day.workout?.session?.status === 'done'

  const dec = decideDayType(state, todayIso)
  const dayLabel = DAY_PLAN[dec.dayType]?.label || dec.dayType
  const hist = liftingHistory(state, todayIso)
  const weekLifts = sessionsThisWeek(hist, todayIso)
  const stepDays = stepDaysThisWeek(state, todayIso, stepTarget)
  const late = hour >= 20

  // Meal signals: protein for recovery (advisory) + adherence (tilts the call).
  const diet = dietToday(day)
  const protein = proteinNote(state, day)
  const offPlanWalk = diet.offPlan ? ` And you ate off-plan today, so don't skip the walk — it's protecting your deficit.` : ''

  // Already lifted today — the session's banked; steps are all that's left.
  if (trainedToday) {
    if (!stepsShort) return { focus: 'done', headline: 'Trained and stepped. Done.', support: 'Session in, steps in. Close the day out — food and sleep do the rest.', advisories: [protein].filter(Boolean) }
    return { focus: 'walk', headline: `Lift's done — now get your 10k in.`,
      support: `Your 10k isn't in yet. A short walk now closes the day and doubles as recovery from the session — mark it done once you hit it.${offPlanWalk}`, advisories: [protein].filter(Boolean) }
  }

  // Lift skipped today (a reason was logged) — training's settled for the day, so
  // the lift stops being the ask. If steps are also in, the day's movement is done.
  if (day.workout?.skip) {
    if (!stepsShort) return { focus: 'done', headline: 'Lift skipped, steps in. Movement handled.', support: "You logged why the lift's off and your 10k is done — that's the day's movement closed. Food and sleep from here.", advisories: [protein].filter(Boolean) }
    return { focus: 'walk', headline: `Lift's off today — a walk closes it out.`,
      support: `You've noted why training's skipped, so the walk is the move now — it protects the deficit on a no-lift day. Mark it done once you hit your 10k.${offPlanWalk}`, advisories: [protein].filter(Boolean) }
  }

  // Rest day — no lift owed, so the walk is the actual work.
  if (dec.rest) {
    if (!stepsShort) return { focus: 'done', headline: 'Rest day, handled.', support: 'No session owed and your steps are in. Let the week of training land.', advisories: [protein].filter(Boolean) }
    return { focus: 'walk', headline: `Off day — the walk is tonight's work.`,
      support: `No lift today; you've trained ${weekLifts}× this week. So tonight the job is your 10k — it's how the deficit holds on rest days. Mark it done once you hit it.${offPlanWalk}`, advisories: [protein].filter(Boolean) }
  }

  // Training day, not yet trained — but does TODAY's session actually fit the
  // remaining gym window? A leg day needs ~an hour; a 30-min window can't hold it.
  const gym = gymStatus(todayIso, hour, minute)
  const session = buildSession(state, todayIso)
  const estMin = estimateSessionMinutes(session)
  const fits = gym.open && gym.minsToClose >= estMin
  const closeSoon = fits && gym.minsToClose < estMin + SESSION_BUFFER_MIN
  const hurry = closeSoon ? ` Gym closes at ${gym.closeLabel} — move fast and skip the treadmill.` : ''
  const gymWhy = !gym.open
    ? `The gym's shut (closes ${gym.closeLabel}).`
    : `A ${dayLabel.toLowerCase()} day runs about ${estMin} min and the gym closes at ${gym.closeLabel}, ${gym.minsToClose} min out — it won't fit tonight.`

  // Pre-workout fuel: training in the evening on an empty stomach (no dinner
  // logged) earns a light-snack nudge — but only when there's room before close.
  const underFueled = hour >= 16 && !diet.dinnerLogged
  const fuel = underFueled
    ? `You haven't had dinner — if you're running empty, a light snack first will carry the heavy sets${closeSoon ? `, but be quick, the gym closes ${gym.closeLabel}` : ''}.`
    : null
  const trainAdvice = [fuel, protein].filter(Boolean)

  // Steps already done → lift if it fits, otherwise call it a night.
  if (!stepsShort) {
    if (fits) return { focus: 'train', headline: `Steps are in. Now the ${dayLabel} session.`,
      support: `${dec.reason} Walk's handled — go train.${hurry}`, advisories: trainAdvice }
    return { focus: 'done', headline: `Steps in — ${dayLabel} moves to tomorrow.`,
      support: `${gymWhy} Nothing more to chase tonight; we hit ${dayLabel} fresh tomorrow.`, advisories: [protein].filter(Boolean) }
  }

  // Weekly lift target already banked? Then an extra session is optional and the
  // real gap is steps — walk regardless of the gym window.
  if (weekLifts >= liftTarget) {
    return { focus: 'walk', headline: `You've hit ${weekLifts} sessions — tonight, close the steps.`,
      support: `Your ${liftTarget}×/week lifting is already banked, so an extra session can wait. The open gap is your 10k. Walk it off; lift again tomorrow if you want the bonus.${offPlanWalk}`, advisories: [protein].filter(Boolean) }
  }

  // Behind on lifts, but today's session won't fit the window — the lift's off
  // tonight. Offer the honest fallback: claw back steps with a walk, or rest.
  if (!fits) {
    return { focus: 'walk', headline: `${dayLabel} won't fit the window — walk or rest tonight.`,
      support: `${gymWhy} You can't get the session in, so don't force it: take a walk to get your 10k in, or just take the night and rest. Either way, ${dayLabel} is first thing tomorrow.${offPlanWalk}`, advisories: [protein].filter(Boolean) }
  }

  // Behind on lifts AND on steps, and the gym's open. Lift wins — it's the one
  // you can't get back; steps you can recover.
  const consistency = stepDays >= 2
    ? `you've cleared steps ${stepDays} day${stepDays > 1 ? 's' : ''} already this week, so one lighter day won't hurt`
    : `make the steps up tomorrow`
  const stepsTail = consistency.startsWith('you') ? 'lean on the week' : 'catch them tomorrow'
  const noTime = late || closeSoon
  // Adherence tilt: off-plan today means the walk matters more. With time, push
  // both; without time, at least flag tomorrow's steps.
  const offPlanTail = diet.offPlan
    ? (noTime ? ` You ate off-plan today — make tomorrow's steps count.` : ` You ate off-plan today, so don't skip that walk — it's protecting the deficit.`)
    : ''
  const after = closeSoon
    ? `Move fast — the gym closes at ${gym.closeLabel}, so skip the treadmill. Let the steps go and ${stepsTail}.`
    : late
      ? `It's late — get the lift in, let the steps go tonight and ${stepsTail}.`
      : `Lift first, then get a short walk in after if you can — every bit helps toward your 10k.`
  return { focus: noTime ? 'train' : 'both', headline: `Skip the walk for now — train. ${dayLabel} day.`,
    support: `Here's the call: you've lifted ${weekLifts}× of ${liftTarget} this week, and a session you skip tonight is gone — but steps you can recover (${consistency}). So the lift comes first. ${after}${offPlanTail}`,
    advisories: trainAdvice }
}
