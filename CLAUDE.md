# CLAUDE.md — localfit resume/context doc

This file is for Claude Code (and the owner) to pick the project up instantly. It
captures architecture, decisions, data model, what's built, and what's pending. Keep it
updated as the project evolves.

## What localfit is

A **personal wellness coach** (not a diary) for one user — Aniruddha. Primary goals: fat
loss (**body fat %, never weight**), muscle, plus skincare, haircare, sleep, diet,
movement. It must feel welcoming and guided (he dislikes logging), speak in an
**authoritative, directive coaching voice**, work **offline**, and never lose data.
Part of an app ecosystem (sibling: `faang-prep`/localcode; a budgeting app later).

## Run it

```bash
npm install
npm run dev          # Express backend (:8788) + Vite dev (proxies /api) — local dev
npm run build        # local build (base '/', same-origin relative API)
npm run start        # serve the local build from Express (http)
npm run build:pages  # GitHub Pages build (base '/localfit/', API -> Mac .local HTTPS)
npm run start:https  # backend over HTTPS on :8788 (needs ./scripts/make-cert.sh first)
```

Owner's Mac: **`Aniruddhas-Mac-mini.local`**, LAN IP **10.0.0.105**, backend port **8788**,
Vite dev typically 5173/5174. GitHub: **andytambe31/localfit**, Pages URL
**https://andytambe31.github.io/localfit/**.

## Architecture

- **localStorage-first.** `LS_KEY='localfit-state'`. Every write saves to localStorage
  instantly (`saveLocal`), sets `pending=true`, and debounce-syncs. The app is fully
  usable offline; the office use case depends on this.
- **Two-way sync.** `doSync()` POSTs full state to `${API_BASE}/api/sync`; server
  `mergeStates()` does **day-level last-write-wins by each day's `_ts`**, unions
  `weightLog`/`bodyFatLog` by date, merges `rewardsClaimed`, and coalesces `activity`
  intervals. Returns merged truth → client adopts it. Backend is the durable source of
  truth; if localStorage is lost, restore from `/api/state`.
- **Resync triggers:** on load, `online` event, `visibilitychange`→visible, and a 60s
  heartbeat; plus a 1.5s debounce after writes. `beforeunload` warns if `pending`.
- **API base is configurable:** `src/config.js` → `API_BASE = import.meta.env.VITE_API_BASE || ''`.
  Empty = same-origin relative (local dev/Express). Pages build injects the Mac's HTTPS
  `.local` URL. Only two fetch sites in App.jsx (`/api/sync`, `/api/state`).
- **PWA:** `public/sw.js` (network-first, cache `localfit-v2`, subpath-safe via
  `self.registration.scope`); registered in `main.jsx` at `${import.meta.env.BASE_URL}sw.js`.
  Vite `base` from `VITE_BASE` (default '/'); manifest/index.html use `%BASE_URL%` /
  relative paths so it works under `/localfit/`.
- **No cloud for data.** Only app *code* is hosted (GitHub Pages). Wellness data lives in
  the phone's localStorage and on the Mac. `data/state.json` and `certs/` are gitignored
  and scrubbed from git history — never commit personal data.

## Hosting model (why it's shaped this way)

iOS only runs service workers / installable PWAs on **HTTPS** (secure context); a plain
`http://10.0.0.105` LAN URL is insecure → no offline PWA. And an **HTTPS page cannot call
an HTTP backend** (mixed-content blocked). So: **frontend on GitHub Pages (HTTPS)** +
**backend on the Mac over HTTPS** (local cert trusted on the devices). Away from home the
app runs on localStorage and reconciles when back home (Mac must be on/online to sync).
Backend has CORS + `Access-Control-Allow-Private-Network: true` for the Pages origin.

## Design system (match exactly; the owner is particular)

- Light editorial theme: bg `#f1ede4` (warm bone), ink `#20201d`, olive `#3d4a32`, dark
  panel `#23291f`. Cream text on dark: `#f4f1e8`; muted olive text `#9aa581`.
- Fonts: **Fraunces** display via `.font-display`; **Hanken Grotesk** body.
- **NO emojis, anywhere.** Authoritative, concise, directive copy.
- Subtle motion only, all gated by `prefers-reduced-motion` (see index.css): button
  press scale, view/modal `fade-in`, opening **splash** (`localfit` wordmark), skincare
  card transitions (`sk-advance`/`sk-back`/`sk-skip`), attention `pulse-attention`, goal
  ring fill (`score-ring-arc`).

## Data model

`state = { profile, days{}, weightLog[], bodyFatLog[], activity[], rewardsClaimed{} }`

- `profile`: `name, stepTarget(10000), gymTargetPerWeek(3), waterTarget(8),
  bodyFatTarget(12), bodyFatDeadline('2026-12-31'), sleepTargetHours(7), bedGoal('23:30'),
  wakeGoal('07:30'), skincare:{ ownedProducts[], startedDate }, measurements{neck,waist,hip}, height, sex`.
- `days[YYYY-MM-DD]`: `{ steps, workout:{did,type}, weight, routines:{skincareAM,skincarePM,haircare},
  water, meals:{breakfast,lunch,dinner: 'on'|'off'|null}, mealNote,
  skincare:{am,pm: {steps:{[id]:'done'|'skipped'}, ts}|null},
  sleep:{start,end,minutes,interruptions:[{at,minutes}],source:'auto'|'manual',confident},
  _ts }`.
- `activity[]`: `{ s, e }` epoch-ms foreground intervals (merge gap 6 min), pruned to 48h.
  Written localStorage-only by `recordActivity()` (no setState, no `pending`) so background
  pings don't trip the "not backed up" banner; the heartbeat sync mirrors them.

## Features (all built)

- **6-month transformation program** (Nov 8 2026 – Apr 30 2027). The calendar spine
  over everything (supersedes the old Phase 1/2 tiers):
  - `src/program.js` (pure): dated `PROGRAM_PHASES` 0–6 (`programPhase`/`programProgress`/
    `phaseProgress`) — the current phase is whichever dated window contains today;
    transitions carry focus but NEVER change a target. `DEFAULT_TARGETS`.
  - **Editable targets**: `profile.targets` (kcal/protein/fat/fiber/water; carbs =
    computed remainder). `diet.js calorieTarget` prefers the manual target (TDEE
    demoted to advisory); `macroTargets()` resolves them. `TargetsModal` edits them.
  - **Training model = rolling Push/Pull/Legs, four days a week (completion-gated).**
    `train.js decideDayType` picks the next session as the least-recently-trained of
    `['push','pull','legs']` (rotation.js `nextType`), and it advances ONLY when a
    workout is completed — `liftingHistory` counts `status:'done'` sessions only, so a
    skipped calendar day leaves the same session queued (never a weekday-pinned
    template). `gymTargetPerWeek` defaults to 4; once the week's four are in, a
    recovery day is recommended. **This supersedes the old weekday Upper/Lower
    schedule for day selection** — `src/schedule.js` / `SESSION_TEMPLATES` /
    `profile.weeklySchedule` / `ScheduleModal` are no longer wired to day-type
    (the "Schedule" editor entry was removed from the dashboard; the modal code
    remains but is unreachable). The 6-month program's **nutrition** side (macro
    targets, phases, meal plan, groceries — all keyed off `profile.program`) is
    unchanged. Periodization waves still drive set/rep/load; `buildSession` builds the
    PPL day from `DAY_PLAN[dayType].core` + one lagging-emphasis isolation. Tests:
    `test/rotation.test.mjs` (12) cover advancement, skipped-day queuing, and that an
    in-progress (non-done) session does not advance the rotation.
  - **Set-level active workout + progression engine**: `src/progression.js` (pure)
    is the one home for double progression — `recommendProgression(prevSets, rx)`
    reads EVERY prior working set + its per-set RIR (not just the top set) and
    returns `{action:'increase'|'maintain'|'reduce'|'insufficient', weight, reps,
    message}`: reduce when the first fresh set is below the rep floor, increase
    only when every set tops the range at target RIR (never on one good set, never
    when RIR is unlogged → "log it first"), else hold and climb reps. Edge cases:
    no history → recommends nothing (never invents), ramped sets anchor on the top
    load, bodyweight climbs reps before adding load, per-equipment increments.
    `train.js targetFor` delegates to it (so session prefills are effort-aware);
    `lastPerformed` now carries per-set `set.rir` (legacy data falls back to the
    old exercise-level `ex.rir`). Each session exercise carries an editable
    **prescription** (`rirMin/rirMax/restSec` + reps/sets/inc; `prescriptionFor`
    resolves defaults by role). `src/workout.js` (pure) runs execution: immutable
    `completeSet`/`editSet`/`clearSet` (duplicate-submission + no-op guards),
    `exerciseComplete`/`nextIncompleteSet`/`resumeExerciseIndex` (auto-complete +
    resume), `exerciseSummary`/`workoutSummary` (volume/reps, next-move buckets,
    PRs only with supporting history). `TrainFlow` logs weight+reps+**RIR per set**
    with live feedback (within/too-easy/too-hard), a non-blocking **rest timer**
    between sets (+30s/pause/skip, compounds rest longer than isolation), a
    "Set N of M" focus line, an auto-complete per-exercise read, and a completion
    rollup (totals + progression opportunities + PRs). Each exercise shows the **last
    completed session** (date + per-set weight×reps×RIR via `train.js lastSessionFor`)
    and a per-set "Last: W×R" hint; weight is pre-filled from the last comparable set,
    so one tap on the done-check logs it (first-time lifts show "enter starting
    values"). Exercise cards set `Card noEdge` + an explicit Previous button — the
    story-style edge-tap zones are suppressed there so they don't intercept the
    done-check / RIR / rest-timer controls on the right. The dashboard
    (`ProgramCenter`) leads with a **prominent Start/Resume CTA** for the next rolling
    session. Tests: `test/progression.test.mjs` (26) + `test/workout.test.mjs` (22),
    both in `npm test`.
  - **Recipe library + plan**: `src/meals.js` (pure) — a SELF-CONTAINED homemade
    recipe library built around the owner's North Quincy Target haul: 9 recipes
    (Berry Chia Oats, Greek Yogurt Crunch, Chicken & Broccoli Rice, Chicken & Black
    Bean, Beef & Sweet Potato, Lean Beef & Black Bean Rice, Roasted Chicken & Sweet
    Potatoes, Garlic Chicken & Spinach, Chicken & Egg Fried Rice) plus the kept
    favorites D (Oikos snack), E (Chicken Wrap), G (Sweetgreen, office). The old
    A/B/C/F were retired. Each recipe carries per-serving macros (kcal/P/C/F/fiber/
    sugar) + structured `ingredients:[{name,qty,unit,note}]` + `steps` + `timeMin`/
    `timeKind`. `scaleMeal(meal, servings, overrides)` scales macros AND ingredient
    amounts (0.5–2×); `mealEntry` logs ONE aggregate diary entry (never ingredients
    separately → no double-count); planned ≠ consumed (the weekly rotation never
    counts until logged). Profile-backed: `customMeals` (custom + seeded overrides),
    `hiddenMeals` (hidden seeded), `favoriteMeals`; `allMeals`/`allMealsMap` merge
    them (idempotent seeding). CRUD helpers `normalizeRecipe`/`makeCustomId`/
    `removeMealPatch` (pure; App applies via `updateProfile`). `recentRecipeIds`
    feeds a "recently eaten" row. `src/MealLibrary.jsx` = the full-screen browse
    surface (category tabs, search, favorites, recently-eaten, per-card serving
    selector, recipe detail with scaled ingredients + method + full nutrition + slot
    picker, create/edit/duplicate/delete). Reached from the "Recipes" tile and the
    Today's-meals card "Browse recipes". `ProgramMealPlan` card (today's rotation →
    log) + `MealPlanModal` (swap slots incl. custom recipes, editable
    `profile.mealPlan`). `WEEKLY_MEAL_PLAN_DEFAULT` = the suggested week;
    `MEAL_GROCERIES` + `weeklyGroceryPlan` drive the shopping list (groceries.js
    gained black_beans/walnuts/pumpkin_seeds/kiwi). Tests: `test/meals.test.mjs` (53).
    Known limit: per-ingredient macro recompute isn't supported (recipes store only
    per-serving totals) — serving scaling drives nutrition; the editor handles
    bespoke macro/ingredient edits.
  - **Command center**: `ProgramCenter` (App.jsx) — dated phase header + progress bar,
    editable macro targets vs logged + remaining, today's scheduled lift/cardio + core/
    mobility + steps + water + sleep (the consolidated "Today's Overview").
  - PENDING for this program: grocery quantities auto-computed from the meal plan,
    meal-prep checklists (Sun/Wed), office/WFH daily routines, weekly-review additions
    (sessions/cardio-min/core/mobility/waist), 2-week photo cadence + front-flexed pose,
    configurable non-punitive habits.
- **Measured metabolism / TDEE** (`src/metabolism.js`, pure; `MetabolismModal` +
  "Metabolism" tile in App.jsx): back-calculates true maintenance from the owner's
  OWN logs by the energy-balance law — `TDEE = avgCompleteKcal − weightSlope(kg/day)
  × 7700` — over the densest consistent-logging stretch (`bestWindow`, optional
  `before` cutoff; the owner stopped logging reliably after moving Aug 2026, so the
  signal is historical). Two accuracy choices over diet.js's older `observedTDEE`:
  (1) **completeness** — only fully-logged days count (`day.dietClosed`, or kcal ≥
  `FULL_DAY_FLOOR` 800), so a one-apple day can't fake a slow metabolism; (2) a
  **window**, not latest-28d, so sparse recent data never poisons it. Reports a
  data-driven **± band** (slope SE ⊕ intake sampling error), a confidence tier, the
  formula BMR + **implied activity multiplier** (measured ÷ formula BMR), and
  **under-/over-reporting flags** (maintenance below BMR×1.15 ⇒ likely under-logged).
  "Use this" writes `profile.activity` (so diet.js `tdee`→`calorieTarget` inherit the
  personalized number and it survives the sparse present) + `profile.measured*`.
  Needs ≥8 weigh-ins + ≥7 complete days over ≥14 days, else refuses. Tests:
  `test/metabolism.test.mjs` (28).
- **Weigh-in** (`WeightCard` in App.jsx, `embedded` mode): the "Weigh in" tile opens
  a `focus==='weight'` card (number input + explicit **Save** button — not blur-only,
  which failed on mobile keypads) that writes `weightLog` + `days[today].weight`.
- **ChatGPT daily import** (`src/dailyImport.js`, pure; `ImportModal` in App.jsx): paste
  a versioned JSON object (schema "1.0") describing a day → validate (size cap, safe
  parse, prototype-pollution guard, range/date checks) → preview the diff (add/update/
  skip/planned/unsupported) → merge into the EXISTING models (cardio/steps/water/weight/
  sleep/nutrition→diary/skincare/haircare/supps/workout/notes). Smart merge is
  idempotent + partial-day-safe; planned≠completed, estimates flagged; "Copy ChatGPT
  instructions" generates the prompt from the schema; last import is undoable. Tests in
  `test/dailyImport.test.mjs` (`npm test`, bundles via esbuild).
- **Grooming** (skincare.js/hair.js): built around the owner's actual products with a
  gradual introduction — skincare wk1-2 gentle (cleanse+cream+SPF), wk3+ niacinamide
  serum ~3×/wk, wk5+ optional weekly resurfacing toner; optional weekly Tree Hut body
  scrub. Haircare: flexible washing, Rogaine on its existing cadence (AM daily, PM
  except weekend rests — unchanged), optional Moroccanoil/curl-cream (curl off by
  default). Progress-photo poses add Face + Hairline. Skincare completion takes a note.
- **Coach** (`buildCoach`): time-phase aware (latenight<5 rest / morning<12 / midday<17 /
  evening<21 / night). Surfaces ONE next action. Skincare sequencing: training is
  EVENING-only, so mornings prompt skincare directly; evenings prompt PM skincare after
  the workout and name the night's active. Bedtime (>=22) nudges the evening routine.
- **Skincare engine** (`src/skincare.js`, pure): `planForDay(dateIso, state)` → AM/PM
  step lists derived from day logs. Shave = rolling every-2-days (overdue flag). Weekly
  actives: **BHA Mon/Thu, retinoid Tue/Fri/Sun**; never two actives/night; carry-over of
  one missed active; weekly caps (retinoid <=3, BHA <=2). Ownership gating + gradual
  ramp-up (one active/week: niacinamide wk1, BHA+vitC wk2, retinoid wk3). `dueSummary()`
  feeds the coach. Products in `PRODUCTS`; owned defaults in `DEFAULT_OWNED`.
- **Guided skincare flow** (`src/SkincareFlow.jsx`): full-screen takeover, one step/card,
  Done/Skip, story-style edge taps to browse, "Not today" backout (no streak penalty),
  completion logs the routine. `100dvh` + pinned footer; overlay scroll-locked.
- **Skin tile states** (dashboard status strip): time-windowed — morning loggable
  **6 AM–12 PM**, evening **6 PM–12 AM**; **locked** (padlock + "Opens 6 AM/PM") outside.
  In-window 'attention'; after 10 PM undone PM = 'urgent' pulsing "Now".
- **Sleep** (`src/sleep.js`, pure): `inferSleep` from the overnight activity gap (bedtime
  = last evening activity, wake = first morning activity), interruptions = blips inside.
  Guards: plausible bedtime/wake hours, clamp to [2h,11h], else `confident:false`.
  `sleepScore` /10 over last 7 nights: duration vs 7h target, late-bedtime penalty
  (grace = bedGoal+30min), interruption penalty. `SleepModal` to correct (manual wins).
- **Goals / On-track** (`GoalsSection`): five circular `ScoreRing`s — sleep, skin, hair,
  diet, move — each /10; overall = rounded avg of non-null rings; weakest-link nudge.
  `dietScore`/`moveScore` are last-14-day helpers. Body-fat target is its own section with
  `BodyFatModal` (US Navy + RFM + BAI tape-measure consensus, `estimateBF`).
- **Rewards** (`RewardsSection`, separate `view==='rewards'` page; `RewardsSummary` card
  on dashboard): streak-based, leisure/non-food ladder (3/7/14/21/30 days). `strongDay()`.

## Key files

```
src/App.jsx          everything wired (data layer, App, FocusCard, GoalsSection, modals, coach, atoms)
src/progression.js   double-progression engine (pure): recommendProgression (all sets + RIR), rirFeedback, prescriptionFor, incrementFor
src/workout.js       set-level execution helpers (pure): completeSet/editSet/clearSet, exerciseComplete, nextIncompleteSet, resumeExerciseIndex, exerciseSummary, workoutSummary
src/TrainFlow.jsx    guided full-screen lifting session (set-level logging, per-set RIR + feedback, rest timer, completion rollup)
src/meals.js         recipe library + weekly plan (pure): recipes, scaleMeal, mealEntry, allMeals, favorites + custom CRUD helpers, planDayTotals, weeklyGroceryPlan
src/MealLibrary.jsx  full-screen recipe browse/detail/editor: category tabs, search, favorites, serving scaling, one-click log, custom CRUD
src/skincare.js      skincare planning engine (pure)
src/SkincareFlow.jsx guided full-screen routine flow
src/sleep.js         sleep inference + scoring (pure)
src/metabolism.js    measured maintenance/TDEE from logs (pure): completeKcal, regress, maintenanceOverWindow, bestWindow, measuredMetabolism, calibrationPatch
src/completeness.js  day-completeness engine (pure): DIMENSIONS, dayPresence, dimensionCoverage, trackedDimensions (adaptive), dayCompleteness, scanDays, applyCompleteness (non-destructive marking + optional empty-day prune). DayAuditModal (App.jsx) is the UI; "Day audit" tile in the More menu Data section
src/config.js        API_BASE
src/index.css        theme, fonts, all animations + reduced-motion guard
server/index.mjs     Express backend: /api/state, /api/sync, /api/day, /api/weight, /api/health; mergeStates; CORS/PNA; optional HTTPS
scripts/make-cert.sh local CA + cert (mkcert or openssl fallback) for the HTTPS backend
.github/workflows/deploy.yml  Pages deploy (npx vite build with VITE_BASE + VITE_API_BASE)
public/sw.js, manifest.webmanifest, icon.svg  PWA shell
```

## PENDING — manual steps the owner must do (Claude can't: no gh/mkcert installed)

1. **Enable GitHub Pages:** repo Settings → Pages → Source = "GitHub Actions", then
   re-run the workflow. (Build already succeeds; only the publish step 404s until this.)
2. **If repo is private on a free plan**, Pages won't publish → make the repo public
   (safe: no data/secrets in it) or use GitHub Pro.
3. **HTTPS backend:** `./scripts/make-cert.sh` → trust `certs/rootCA.pem` on the Mac
   (keychain) and iPhone (AirDrop → install profile → Settings → General → About →
   Certificate Trust Settings) → `npm run start:https`.
4. Then on the phone: open the Pages URL → Add to Home Screen.

## Gotchas / notes

- The working tree's `data/state.json` is the owner's REAL data (height 170, sex male,
  measurements neck38/waist94/hip110, bodyFatLog 26.6%). It's gitignored and scrubbed from
  history — never re-add it. A stray `rewardsClaimed:{"7":...}` from old testing exists in
  his localStorage (cosmetic; union-merge can't delete it — a "reset rewards" action was
  offered).
- `npm run build` runs a `sync` step that copies `data/state.json` → `public/state.json`
  locally; CI uses `npx vite build` directly to avoid bundling any data.
- Sleep scores need a few days of evening/morning app opens before they're meaningful;
  early reads show `estimated` and are correctable.
- Body-fat skinfold precision (thigh/back) needs a ~$10 caliper → can add Jackson-Pollock
  mode later. Currently tape-only consensus.

## Likely next items

- Confirm Pages is live; wire/verify HTTPS sync from the hosted app at home.
- Offered-but-not-built: repeatable/editable rewards, body-fat milestone rewards, "reset
  rewards" action, progress photos, Jackson-Pollock caliper mode.
- Tailscale option for private HTTPS (alternative to the .local cert route) if desired.
