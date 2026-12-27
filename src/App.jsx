import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts'
import SkincareFlow from './SkincareFlow'
import TrainFlow from './TrainFlow'
import RecipeFlow from './RecipeFlow'
import { todaysPlate } from './recipes'
import { stockLevel, cycleStock, shoppingList, lowCount, restockDue, STOCK_LABEL, PERISH_TIERS, PERISH_META, GROCERY_CATALOG, GROCERY_BY_ID } from './groceries'
import { prepForDay, STORAGE_NOTES } from './prep'
import { parseImport, planImport, applyImport, buildImportPrompt, IMPORT_CATEGORIES } from './dailyImport'
import { buildSession, estimateSessionMinutes, decideEveningPriority, recentSessions, bestLifts, liftProgress, plateLabel, DB_EXERCISES, swapOptions, buildArmDaySession } from './train'
import { trainingPhase } from './periodize'
import { currentPhaseId, currentPhase, phaseDef, startPhasePatch, nextPhaseId, phaseElapsed, PHASE_DEFS } from './phase'
import { PROGRAM, DEFAULT_TARGETS, programPhase, programProgress, phaseProgress, programWindow } from './program'
import { WEEKLY_SCHEDULE_DEFAULT, WEEKDAY_LABEL, SESSION_OPTIONS, scheduleFor, templateFor } from './schedule'
import { MEAL_LIBRARY, MEAL_LIST, SLOTS, SLOT_LABEL, mealById, planFor, mealPlanForDate, planDayTotals, mealEntry, WEEKLY_MEAL_PLAN_DEFAULT, weeklyGroceryPlan, allMeals, toggleFavorite, normalizeRecipe, makeCustomId, removeMealPatch } from './meals'
import MealLibrary from './MealLibrary'
import { DEFAULT_SUPPS, LOOSE_SKIN_NOTE, SUPPLEMENTS, suppsDue, suppGroupsForDay } from './supps'
import { weeklyCheckin, deficitCoach } from './adapt'
import { buildReview } from './review'
import { strengthGoalsFor } from './strengthGoals'
import { allPhotos, putPhoto, deletePhoto, compressImage, POSES } from './photos'
import { EXPORT_LENSES, buildDayPlanPrompt, parseDayPlan } from './statsExport'
import { buildWeightTimeline } from './timeline'
import { measuredMetabolism, calibrationPatch } from './metabolism'
import { scanDays, applyCompleteness, trackedDimensions, resolveRules, labelFor, DIMENSIONS, markerFor } from './completeness'
import { SKIP_REASONS, skipRecord, movementAccount, stepsHit } from './makeup'
import { buildReflectionPrompt, parseReflection } from './reflect'
import { activeVacation, upcomingVacation, returnWindow, vacationBudget, reassurance } from './vacation'
import { lookupBarcode, parsePortion } from './barcode'
import { hairDue } from './hair'
import HairFlow from './HairFlow'
import BodyFatFlow from './BodyFatFlow'
import JourneyView from './JourneyView'
import YogaFlow from './YogaFlow'
import { yogaScore, yogaDue, yogaSessionsInWindow, yogaDone } from './yoga'
import CardioFlow from './CardioFlow'
import { cardioScore, cardioMinutesInWindow, cardioDue, restingHrTrend, cardioTypeName, cardioRamp, rampTargetMin } from './cardio'
import { journeysFor } from './journeys'
import { LOCATIONS, defaultLocation, pantryFor, effectivePantry, calorieTarget, calorieBreakdown, calorieZone, dayTotals, entryFromItem, mealForTime, MEAL_ORDER, MEAL_LABEL, groupOf, GROUP_ORDER, dayCritique, isUnhealthy, applyMods, buildFromComponents, componentsFromItem, isSeedFood, FOOD_UNITS, FOOD_LOCS, FIBER_TARGET, SUGAR_LIMIT, dietScore as foodScore, PROTEIN_TARGET_DEFAULT, proteinRange, proteinStatus, proteinGapCombos, mealProteinDistribution, buildFoodLogPrompt, parseFoodImport, SINGLE_FOOD_PROMPT, parseFoodItem, phase2MealPlan, macroTargets } from './diet'
import RecipeBuilder from './RecipeBuilder'
import { PRODUCTS, DEFAULT_OWNED, dueSummary, PRODUCT_BY_ID, SKIN_CAUTIONS } from './skincare'
import { inferSleep, lastNightSleep, sleepScore, scoreNight, recoveryState, sleepNeedsConfirm, fmtDuration, fmtClock } from './sleep'
import { API_BASE } from './config'

/* ---------- data layer: localStorage-first, best-effort backend mirror ---------- */
const LS_KEY = 'localfit-state'
const isoToday = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` }
const DEFAULT_STATE = {
  profile: { name: 'Aniruddha', stepTarget: 10000, gymTargetPerWeek: 4, waterTarget: 8, bodyFatTarget: 12, bodyFatDeadline: '2026-12-31', sleepTargetHours: 7, bedGoal: '23:30', wakeGoal: '07:30', skincare: { ownedProducts: [...DEFAULT_OWNED], startedDate: isoToday() } },
  days: {},
  weightLog: [],
  bodyFatLog: [],
  activity: [],
}
const ensureProfile = (p = {}) => {
  p.waterTarget ??= 8; p.bodyFatTarget ??= 12; p.bodyFatDeadline ??= '2026-12-31'
  p.sleepTargetHours ??= 7; p.bedGoal ??= '23:30'; p.wakeGoal ??= '07:30'
  p.trainStart ??= isoToday() // anchors the periodization macrocycle (Monday-aligned in the engine)
  p.supps ??= { enabled: [...DEFAULT_SUPPS] } // daily supplement stack, folded into AM/PM routines
  p.skincare ??= {}
  p.skincare.ownedProducts ??= [...DEFAULT_OWNED]
  p.skincare.startedDate ??= isoToday()
  delete p.calorieCeiling // manual ceiling pin retired — the ceiling is coach-driven (TDEE − deficit)
  return p
}
const loadLocal = () => { try { const s = localStorage.getItem(LS_KEY); return s ? JSON.parse(s) : null } catch { return null } }

// This state is the ONLY copy of the user's data — a failed write must never be
// silent, or a logged meal/weight can vanish on the next reload. If a write
// throws (storage pressure / quota), shed the throwaway activity log — just
// foreground pings — and retry so the real data (days, food, weights) still
// lands. If it STILL fails, shout via onSaveFailed so the UI can warn and push
// an export before anything is lost. Returns true only when the write persisted.
let onSaveFailed = null
const writeLS = (obj) => { localStorage.setItem(LS_KEY, JSON.stringify(obj)); return true }
const saveLocal = (s) => {
  try { return writeLS(s) }
  catch {
    try {
      // Retry without activity (non-critical, re-derived from live pings).
      const ok = writeLS({ ...s, activity: [] })
      if (ok && Array.isArray(s.activity)) s.activity.length = 0
      return ok
    } catch {
      try { onSaveFailed?.() } catch { /* noop */ }
      return false
    }
  }
}

// Record that the app is active right now. Appends/extends the current activity
// interval and prunes anything older than 48h. Persists straight to localStorage
// (no setState / no `pending`) so background pings never raise the "not backed up"
// banner — the next heartbeat doSync mirrors it to the backend for free.
const ACTIVITY_GAP = 6 * 60 * 1000
const ACTIVITY_KEEP = 48 * 60 * 60 * 1000
function recordActivity() {
  const s = loadLocal(); if (!s) return
  const now = Date.now()
  const act = Array.isArray(s.activity) ? s.activity : []
  const last = act[act.length - 1]
  if (last && now - last.e <= ACTIVITY_GAP) last.e = now
  else act.push({ s: now, e: now })
  s.activity = act.filter((iv) => iv.e >= now - ACTIVITY_KEEP)
  saveLocal(s)
}
const clone = (o) => JSON.parse(JSON.stringify(o))
const defaultDay = () => ({
  steps: 0, workout: { did: false, type: '' }, weight: null,
  routines: { skincareAM: false, skincarePM: false, haircare: false, haircareAM: false, haircarePM: false },
  water: 0, meals: { breakfast: null, lunch: null, dinner: null }, mealNote: '',
  food: [], // running protein-first food log (diet feature)
  skincare: { am: null, pm: null },
  hair: { am: null, pm: null },
})
function deepMerge(t, p) {
  for (const [k, v] of Object.entries(p || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)) t[k] = deepMerge(t[k] && typeof t[k] === 'object' ? t[k] : {}, v)
    else t[k] = v
  }
  return t
}
let _syncTimer = null

export default function App() {
  const [state, setState] = useState(null)
  const today = isoToday()
  const now = new Date(); const hour = now.getHours(); const minute = now.getMinutes()
  const [override, setOverride] = useState(null)
  const [view, setView] = useState('home') // 'home' | 'rewards'
  const [flow, setFlow] = useState(null) // 'am' | 'pm' | null — guided skincare takeover
  const [hairFlow, setHairFlow] = useState(null) // 'am' | 'pm' | null — guided hair takeover
  const [training, setTraining] = useState(false) // guided gym session takeover
  const [yogaOpen, setYogaOpen] = useState(false) // guided yoga/mobility takeover
  const [cardioOpen, setCardioOpen] = useState(false) // guided Zone-2 cardio takeover
  const [pendingSwap, setPendingSwap] = useState(null) // day-type to open the trainer pre-swapped to
  const [autoTailor, setAutoTailor] = useState(false) // open TrainFlow straight into AI-tailoring (from the day plan)
  const [manageProducts, setManageProducts] = useState(false)
  const [manageSupps, setManageSupps] = useState(false)
  const [targetsOpen, setTargetsOpen] = useState(false) // editable daily macro/calorie targets
  const [scheduleOpen, setScheduleOpen] = useState(false) // editable weekly training schedule
  const [mealPlanOpen, setMealPlanOpen] = useState(false) // editable daily meal plan
  const [importOpen, setImportOpen] = useState(false) // ChatGPT daily import
  const [prepOpen, setPrepOpen] = useState(false) // meal-prep checklist modal (from the More hub)
  const [checkinOpen, setCheckinOpen] = useState(false) // weekly check-in modal (from the More hub)
  const lastImportRef = useRef(null) // most recent import, for undo
  const [liftsOpen, setLiftsOpen] = useState(false) // PRs / best-lifts view (declared before overlayOpen uses it)
  const [diaryOpen, setDiaryOpen] = useState(false) // success-heatmap diary (declared before overlayOpen uses it)
  const [recipesOpen, setRecipesOpen] = useState(false) // guided recipe flow (declared before overlayOpen uses it)
  const [mealLibOpen, setMealLibOpen] = useState(false) // recipe library (browse / log / custom CRUD)
  const [auditOpen, setAuditOpen] = useState(false) // day-data completeness audit + migration
  const [menuOpen, setMenuOpen] = useState(false) // "More" menu — everything off the minimal landing
  const [groceriesOpen, setGroceriesOpen] = useState(false) // pantry stock + shopping list (declared before overlayOpen uses it)
  const [journeyView, setJourneyView] = useState(null) // 'skin'|'lean'|'sleep' — full journey detail page
  const [shareOpen, setShareOpen] = useState(false) // Instagram-ready daily summary card
  const [photosOpen, setPhotosOpen] = useState(false) // progress photos + collage (IndexedDB-backed)
  const [bfOpen, setBfOpen] = useState(false) // body-fat estimator (lifted so the journey page can open it too)
  const [metabOpen, setMetabOpen] = useState(false) // measured-metabolism (TDEE) calibrator
  const [sleepOpen, setSleepOpen] = useState(false) // sleep correction (lifted for the journey page)
  const [dayPlanOpen, setDayPlanOpen] = useState(false) // "plan the rest of my day" AI briefing
  const [booting, setBooting] = useState(true) // opening splash
  const [bootLeaving, setBootLeaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false) // a localStorage write hard-failed → warn, don't lose data silently

  // Wire saveLocal's hard-failure signal to a visible warning. A failed write
  // means the change is only in memory — the user must export before a reload.
  useEffect(() => { onSaveFailed = () => setSaveFailed(true); return () => { onSaveFailed = null } }, [])

  // Opening splash: hold the wordmark briefly, fade out, then reveal the app.
  useEffect(() => {
    const fade = setTimeout(() => setBootLeaving(true), 1150)
    const done = setTimeout(() => setBooting(false), 1650)
    return () => { clearTimeout(fade); clearTimeout(done) }
  }, [])

  // Lock page scroll while a full-screen overlay is open, so a swipe can't drag
  // the dashboard out from behind the card.
  // NOTE: only components that DON'T lock body-scroll themselves belong here.
  // Self-locking takeovers (BodyFatFlow, CardioFlow, YogaFlow) manage their own
  // lock and must stay out, or the two effects fight and freeze the dashboard.
  // NB: dayPlanOpen is intentionally NOT here — DayPlanModal manages its own body
  // scroll lock (like the food/reflect/stats modals). Adding it too double-locks
  // and leaves the page frozen after close.
  const overlayOpen = !!flow || !!hairFlow || training || manageProducts || manageSupps || targetsOpen || scheduleOpen || mealPlanOpen || importOpen || prepOpen || checkinOpen || liftsOpen || diaryOpen || !!recipesOpen || mealLibOpen || auditOpen || menuOpen || groceriesOpen || !!journeyView || sleepOpen || booting
  useEffect(() => {
    if (!overlayOpen) return
    const { overflow, position, width } = document.body.style
    document.body.style.overflow = 'hidden'
    document.documentElement.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = overflow
      document.body.style.position = position
      document.body.style.width = width
      document.documentElement.style.overflow = ''
    }
  }, [overlayOpen])
  // Data is localStorage-first — every change is saved to the device instantly.
  // There's no backend; durability comes from a manual Export to Files (iCloud
  // Drive). `pending` = changes made since the last export; lastBackup tracks it.
  const [pending, setPending] = useState(false)
  const [lastBackup, setLastBackup] = useState(() => Number(localStorage.getItem('localfit-last-backup')) || null)
  const [backupOpen, setBackupOpen] = useState(false)
  const [foodReview, setFoodReview] = useState(false) // dashboard shortcut → today's food
  const scheduleSync = () => {} // sync retired; kept as a no-op so write paths stay clean

  // Export the whole local state as a JSON file → the iOS share sheet ("Save to
  // Files"), or a download elsewhere. Marks the data as backed up.
  async function exportData() {
    const data = loadLocal() || state
    const json = JSON.stringify(data)
    const name = `localfit-backup-${isoToday()}.json`
    try {
      const file = new File([json], name, { type: 'application/json' })
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        // Files only — passing title/text makes iOS save a stray .txt alongside the JSON.
        await navigator.share({ files: [file] })
      } else {
        const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
        const a = document.createElement('a'); a.href = url; a.download = name
        document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url)
      }
      const now = Date.now()
      localStorage.setItem('localfit-last-backup', String(now))
      setLastBackup(now); setPending(false)
    } catch { /* user cancelled the share sheet — leave state as-is */ }
  }
  // Restore from a backup file's text (replaces this device's data, with a confirm).
  function importData(text) {
    let data
    try { data = JSON.parse(text) } catch { window.alert("That file isn't valid JSON."); return }
    if (!data || typeof data !== 'object' || !data.days) { window.alert("That doesn't look like a localfit backup."); return }
    if (!window.confirm("Replace this device's data with the backup? Anything not exported will be overwritten.")) return
    ensureProfile(data.profile ||= {})
    saveLocal(data); setState(data); setBackupOpen(false)
  }

  useEffect(() => {
    const local = loadLocal()
    if (local) {
      ensureProfile(local.profile ||= {})
      if (Array.isArray(local.pantry)) local.pantry = local.pantry.filter((it) => !it.seed) // drop legacy seed items
      // One-time migration: diary entries are frozen snapshots, so foods logged
      // before `sugar` existed read 0. Backfill from the pantry by id (scaled by
      // the entry's qty). Idempotent — only fills entries missing the field.
      const _byId = Object.fromEntries(effectivePantry(local).map((p) => [p.id, p]))
      for (const d of Object.values(local.days || {})) {
        for (const e of d.food || []) {
          const p = _byId[e.id], q = e.qty || 1
          if (e.sugar == null) e.sugar = p && p.sugar ? Math.round(p.sugar * q * 10) / 10 : 0
          if (e.fiber == null) e.fiber = p && p.fiber ? Math.round(p.fiber * q * 10) / 10 : 0
        }
      }
      // One-time migration: dumbbell-lift weights were logged as the summed pair;
      // halve them to the per-dumbbell convention. Guarded so it runs exactly once.
      if (!local.profile.dbHalveV1) {
        for (const d of Object.values(local.days || {})) {
          for (const ex of d.workout?.session?.exercises || []) {
            if (!DB_EXERCISES.has(ex.id)) continue
            for (const s of ex.sets || []) if (s.weight > 0) s.weight = Math.round((s.weight / 2) * 2) / 2
          }
        }
        local.profile.dbHalveV1 = true
      }
      saveLocal(local)
      setState(local)
    } else {
      // First run / storage cleared → start fresh. Restore a prior backup via Import.
      const init = DEFAULT_STATE; ensureProfile(init.profile ||= {})
      setState(init); saveLocal(init)
    }
    // Record foreground activity (feeds sleep inference from the overnight gap).
    recordActivity()
    const onVisible = () => { if (document.visibilityState === 'visible') recordActivity() }
    document.addEventListener('visibilitychange', onVisible)
    const heartbeat = setInterval(recordActivity, 60000)
    return () => { document.removeEventListener('visibilitychange', onVisible); clearInterval(heartbeat) }
  }, [])

  // keepFocus: don't collapse the open focus card (for rapid repeat taps like
  // water +/-, where snapping back to the dashboard after each tap is the bug).
  function patch(p, keepFocus = false) {
    setState((prev) => {
      const next = clone(prev)
      next.days[today] = next.days[today] || defaultDay()
      deepMerge(next.days[today], p)
      next.days[today]._ts = Date.now()
      saveLocal(next)
      return next
    })
    if (!keepFocus) setOverride(null)
    setPending(true)
    scheduleSync()
  }
  // Timestamp an action that carries no time of its own (water, steps, weight), so
  // the day's narrative can show WHEN it happened. Append-only, keeps the last 60.
  function logEvent(kind, meta) {
    setState((prev) => {
      const next = clone(prev)
      next.days[today] = next.days[today] || defaultDay()
      const evs = [...(next.days[today].events || []), { kind, at: Date.now(), ...(meta || {}) }]
      next.days[today].events = evs.slice(-60)
      next.days[today]._ts = Date.now()
      saveLocal(next)
      return next
    })
    setPending(true)
    scheduleSync()
  }
  // Skip today's lift or steps with a reason. Owed-ness (whether a make-up is
  // due) is derived from the reason inside skipRecord. Keep the movement card
  // pinned so the acknowledgment/make-up plan shows right where they tapped.
  function skipMove(kind, reasonId) {
    const rec = skipRecord(reasonId, Date.now())
    patch(kind === 'gym' ? { workout: { skip: rec } } : { stepsSkip: rec })
    setOverride('movement')
  }
  function undoSkipMove(kind) {
    patch(kind === 'gym' ? { workout: { skip: null } } : { stepsSkip: null })
    setOverride('movement')
  }
  // Save an AI-generated plan for the rest of the day. Beyond the checklist, the
  // plan can DRIVE the day: trainingDayType swaps today's session (read by
  // decideDayType), and movement names how to get today's steps in.
  function saveDayPlan(plan) {
    if (!plan) return
    setState((prev) => {
      const next = clone(prev)
      next.days[today] = next.days[today] || defaultDay()
      next.days[today].plan = { items: plan.items || [], trainingDayType: plan.trainingDayType || null, movement: plan.movement || null, focus: plan.focus || null, ts: Date.now(), source: 'ai' }
      next.days[today]._ts = Date.now()
      saveLocal(next); return next
    })
    setPending(true); scheduleSync()
  }
  function togglePlanItem(id) {
    setState((prev) => {
      const next = clone(prev)
      const pl = next.days[today]?.plan
      if (pl?.items) { pl.items = pl.items.map((it) => (it.id === id ? { ...it, done: !it.done } : it)); next.days[today]._ts = Date.now() }
      saveLocal(next); return next
    })
    setPending(true); scheduleSync()
  }
  function clearDayPlan() {
    setState((prev) => {
      const next = clone(prev)
      if (next.days[today]) { next.days[today].plan = null; next.days[today]._ts = Date.now() }
      saveLocal(next); return next
    })
    setPending(true); scheduleSync()
  }
  // An AI-captured reflection on why something didn't happen. Training/steps feed
  // the make-up ledger via the same skip record (owed comes from the reflection);
  // any other domain is stored as a freeform note on the day for pattern-mining.
  function logReflection(reflection) {
    if (!reflection) return
    const rec = { reason: reflection.category, label: reflection.label, owed: !!reflection.owed, ts: Date.now(), detail: reflection.detail, adjustment: reflection.adjustment, source: 'ai' }
    if (reflection.domain === 'train') { patch({ workout: { skip: rec } }); setOverride('movement') }
    else if (reflection.domain === 'steps') { patch({ stepsSkip: rec }); setOverride('movement') }
    else {
      setState((prev) => {
        const next = clone(prev)
        next.days[today] = next.days[today] || defaultDay()
        next.days[today].reflections = [...(next.days[today].reflections || []), { ...reflection, ts: Date.now(), source: 'ai' }]
        next.days[today]._ts = Date.now()
        saveLocal(next); return next
      })
      setPending(true); scheduleSync()
    }
  }
  // Steps are binary: one tap confirms you hit your 10k (count not tracked).
  // Marking done clears any steps-skip for the day.
  function setStepsDone(done) {
    patch({ stepsDone: done, ...(done ? { stepsSkip: null } : {}) })
    if (done) logEvent('steps')
    setOverride('movement')
  }
  function saveWeight(kg) {
    setState((prev) => {
      const next = clone(prev)
      next.days[today] = next.days[today] || defaultDay()
      next.days[today].weight = kg
      next.days[today]._ts = Date.now()
      next.weightLog = next.weightLog || []
      const e = next.weightLog.find((w) => w.date === today)
      if (e) e.kg = kg; else next.weightLog.push({ date: today, kg })
      next.weightLog.sort((a, b) => a.date.localeCompare(b.date))
      saveLocal(next)
      return next
    })
    // Weight is logged from the always-on top card now, so don't reset the focus
    // override (that would close whatever card the user is currently in).
    logEvent('weight', { kg })
    setPending(true)
    scheduleSync()
  }
  function saveBodyFat(pct) {
    setState((prev) => {
      const next = clone(prev)
      next.bodyFatLog = next.bodyFatLog || []
      const e = next.bodyFatLog.find((x) => x.date === today)
      if (e) e.pct = pct; else next.bodyFatLog.push({ date: today, pct })
      next.bodyFatLog.sort((a, b) => a.date.localeCompare(b.date))
      saveLocal(next)
      return next
    })
    setPending(true)
    scheduleSync()
  }
  function updateProfile(p) {
    setState((prev) => {
      const next = clone(prev)
      next.profile = { ...next.profile, ...p }
      saveLocal(next)
      return next
    })
    setPending(true)
    scheduleSync()
  }
  // Begin a program phase — stamps today as the phase start and copies the phase's
  // deficit / training-days / protein dials onto the profile so the diet + training
  // engines step up immediately.
  function startPhase(id) {
    updateProfile(startPhasePatch(id, today))
  }
  // Activate the 6-month program for this profile: seed the editable program dates
  // and daily targets once, so the manual calorie/macro targets take effect app-wide.
  // Only fills what's missing — never overwrites edits. (Reads state.profile directly
  // since the `profile` binding is declared after the hooks.)
  const seedProgram = !booting && state?.profile && (!state.profile.program || !state.profile.targets || !state.profile.trainStart)
  useEffect(() => {
    if (!seedProgram) return
    const pf = state.profile
    updateProfile({
      ...(pf.program ? {} : { program: { ...PROGRAM } }),
      ...(pf.targets ? {} : { targets: { ...DEFAULT_TARGETS } }),
      ...(pf.trainStart ? {} : { trainStart: PROGRAM.start }),
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedProgram])
  // One-time skincare catalog migration: adopt the owned-product line and restart
  // the gradual introduction from the program start, preserving other skincare
  // settings (sensitive flag, etc.). Historical logs keep their step ids.
  const migrateSkin = !booting && state?.profile && (state.profile.skincare?.catalogV || 0) < 2
  useEffect(() => {
    if (!migrateSkin) return
    const sk = state.profile.skincare || {}
    updateProfile({ skincare: { ...sk, ownedProducts: [...DEFAULT_OWNED], startedDate: PROGRAM.start, catalogV: 2 } })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [migrateSkin])
  // One-time schedule: place the requested Arm Day workout on 2026-11-14 as a
  // not-started session, idempotently. Only acts on that date, only when no session
  // has been started/finished for the day — so it never overwrites real training and
  // re-running is a no-op. Not a recurring default.
  const ARM_DAY_DATE = '2026-11-14'
  const scheduleArm = !booting && !!state?.days && today === ARM_DAY_DATE && (() => {
    const s = state.days?.[ARM_DAY_DATE]?.workout?.session
    if (s?.status === 'active' || s?.status === 'done' || state.days?.[ARM_DAY_DATE]?.workout?.did) return false
    return !(s?.armScheduled && s?.status === 'scheduled') // already scheduled → skip
  })()
  useEffect(() => {
    if (!scheduleArm) return
    setState((prev) => {
      const next = clone(prev)
      next.days[ARM_DAY_DATE] = next.days[ARM_DAY_DATE] || defaultDay()
      const w = next.days[ARM_DAY_DATE].workout
      // Guard again inside the updater: never clobber a started/finished session.
      if (w?.session && (w.session.status === 'active' || w.session.status === 'done' || w.did)) return prev
      next.days[ARM_DAY_DATE].workout = { did: false, type: 'Arm Day', session: buildArmDaySession(next, ARM_DAY_DATE) }
      next.days[ARM_DAY_DATE]._ts = Date.now()
      saveLocal(next)
      return next
    })
    setPending(true)
    scheduleSync()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduleArm])
  // Manual sleep correction — writes today's sleep object (override wins over inference).
  function saveSleep(sleep) { patch({ sleep: { ...sleep, source: 'manual' } }) }
  // Morning one-tap confirmations of the inferred estimate.
  function confirmSleep(inferred) { if (inferred) patch({ sleep: { ...inferred, source: 'manual', confirmed: true } }) }
  function poorSleep() { patch({ sleep: { source: 'quality', userQualityRating: 5, ts: Date.now() } }) }
  function claimReward(days) {
    setState((prev) => {
      const next = clone(prev)
      next.rewardsClaimed = next.rewardsClaimed || {}
      next.rewardsClaimed[days] = today
      saveLocal(next)
      return next
    })
    setPending(true)
    scheduleSync()
  }

  // Guided skincare routine finished — log the steps and flip the streak boolean.
  function completeRoutine(slot, log) {
    const routineKey = slot === 'am' ? 'skincareAM' : 'skincarePM'
    patch({ skincare: { [slot]: log }, routines: { [routineKey]: true } })
    setFlow(null)
  }
  // Supplements are taken with a meal (own card, not the skincare flow) but still
  // log to their own bucket (day.supps.{am,pm}) so they never skew the skincare
  // score. Tapping a supp toggles it taken / not taken.
  function toggleSupp(slot, id) {
    setState((prev) => {
      const next = clone(prev)
      next.days[today] = next.days[today] || defaultDay()
      const supps = { ...(next.days[today].supps || {}) }
      const bucket = { ...(supps[slot] || {}) }
      const steps = { ...(bucket.steps || {}) }
      if (steps[id] === 'done') delete steps[id]
      else steps[id] = 'done'
      supps[slot] = { ...bucket, steps, ts: Date.now() }
      next.days[today].supps = supps
      next.days[today]._ts = Date.now()
      saveLocal(next)
      return next
    })
    setPending(true)
    scheduleSync()
  }
  // Guided hair routine finished — log the steps; haircare stays true for scoring.
  function completeHairRoutine(slot, log) {
    const routineKey = slot === 'am' ? 'haircareAM' : 'haircarePM'
    patch({ hair: { [slot]: log }, routines: { [routineKey]: true, haircare: true } })
    setHairFlow(null)
  }

  // Persist the whole training session into today's workout (wholesale, so set
  // edits and cursor survive a reload). `did` flips true only on completion.
  function writeSession(session) {
    setState((prev) => {
      const next = clone(prev)
      next.days[today] = next.days[today] || defaultDay()
      const w = next.days[today].workout || { did: false, type: '' }
      w.session = session
      w.did = session.status === 'done'
      if (session.label) w.type = session.label
      next.days[today].workout = w
      // Owed-day bookkeeping: a swap sets owedDay; completing that day clears it.
      if (session.status === 'done' && next.profile?.owedDay === session.dayType) next.profile.owedDay = null
      next.days[today]._ts = Date.now()
      saveLocal(next)
      return next
    })
    setPending(true)
    scheduleSync()
  }
  // Record that today's scheduled day was swapped out → it's owed next session.
  function oweDay(dayType) { if (dayType) updateProfile({ owedDay: dayType }) }

  // Guided yoga session finished — write the whole session onto today's yoga.
  function saveYoga(payload) {
    setState((prev) => {
      const next = clone(prev)
      next.days[today] = next.days[today] || defaultDay()
      next.days[today].yoga = payload
      next.days[today]._ts = Date.now()
      saveLocal(next)
      return next
    })
    setYogaOpen(false)
    setPending(true)
    scheduleSync()
  }

  // Guided Zone-2 cardio finished — write the session onto today's cardio.
  function saveCardio(payload) {
    setState((prev) => {
      const next = clone(prev)
      next.days[today] = next.days[today] || defaultDay()
      next.days[today].cardio = payload
      next.days[today]._ts = Date.now()
      saveLocal(next)
      return next
    })
    setCardioOpen(false)
    setPending(true)
    scheduleSync()
  }

  // Day-completeness migration — mark every day complete/incomplete/empty (and,
  // when asked, drop truly-empty days). Non-destructive by default; returns the
  // run summary so the audit UI can report what changed.
  function runCompleteness(opts = {}) {
    const r = applyCompleteness(state, state.profile || {}, opts)
    setState(() => { saveLocal(r.state); return r.state })
    setPending(true)
    scheduleSync()
    return { changed: r.changed, pruned: r.pruned, summary: r.summary }
  }
  // Update the owner's custom completeness rules (which dimensions must count).
  function setCompletenessRules(patch) {
    updateProfile({ completenessRules: { ...(profile.completenessRules || {}), ...patch } })
  }
  // Morning resting heart rate — the headline heart biomarker, trended over time.
  function saveRestingHr(bpm) { if (bpm > 0) patch({ restingHr: bpm }) }

  // Resume a locked-in session: if today's workout is still 'active' on load,
  // drop straight back into the takeover instead of the dashboard.
  const resumedRef = useRef(false)
  useEffect(() => {
    if (!state || resumedRef.current) return
    resumedRef.current = true
    if (state.days?.[today]?.workout?.session?.status === 'active') setTraining(true)
  }, [state, today])

  // --- diet: one running food log per day ---
  function logFood(item, qty = 1) {
    setState((prev) => {
      const next = clone(prev)
      next.days[today] = next.days[today] || defaultDay()
      next.days[today].food = [...(next.days[today].food || []), entryFromItem(item, Date.now(), qty)]
      next.days[today]._ts = Date.now()
      saveLocal(next); return next
    })
    setPending(true); scheduleSync()
  }
  // Append AI-parsed food entries (from the "log with AI" round-trip) to today.
  function importFoods(entries) {
    if (!entries?.length) return
    setState((prev) => {
      const next = clone(prev)
      next.days[today] = next.days[today] || defaultDay()
      next.days[today].food = [...(next.days[today].food || []), ...entries]
      next.days[today]._ts = Date.now()
      saveLocal(next); return next
    })
    setPending(true); scheduleSync()
  }
  // Log a planned meal from the weekly plan — drops its estimated macros into the
  // diary as a food entry (the normal food logger can then adjust portions).
  function logPlannedMeal(meal, slot) {
    importFoods([mealEntry(meal, slot, Date.now())])
  }
  // --- recipe library: log a scaled recipe as ONE consumed entry; favorite +
  // custom-recipe CRUD, all persisted on the profile so they survive the merge. ---
  function logRecipe(meal, slot, servings = 1) {
    importFoods([mealEntry(meal, slot, Date.now(), servings)])
  }
  function toggleFavRecipe(id) {
    updateProfile({ favoriteMeals: toggleFavorite(profile, id) })
  }
  // Create or edit a custom recipe. Editing a seeded recipe stores a custom
  // override under its id. Returns the id so the UI can open the saved recipe.
  function saveRecipe(input, editId) {
    const id = editId || makeCustomId(input.name, profile)
    const rec = normalizeRecipe(input, id)
    updateProfile({ customMeals: { ...(profile.customMeals || {}), [id]: rec } })
    return id
  }
  function deleteRecipe(id) {
    updateProfile(removeMealPatch(profile, id))
  }
  // Apply a validated ChatGPT import payload to the relevant day. Snapshots the
  // target day (+ its weigh-in) first so the import can be undone. Transactional:
  // one setState, all ops applied or none.
  function doImport(payload) {
    let counts = null
    setState((prev) => {
      const next = clone(prev)
      const date = payload.date
      const prevDay = next.days[date] ? JSON.parse(JSON.stringify(next.days[date])) : null
      const prevW = (next.weightLog || []).find((w) => w.date === date)
      lastImportRef.current = { date, prevDay, prevW: prevW ? { ...prevW } : null, hadW: !!prevW }
      const res = applyImport(next, payload)
      counts = res.counts
      saveLocal(next)
      return next
    })
    setPending(true)
    scheduleSync()
    return counts
  }
  // Undo the most recent import — restore the snapshotted day + weigh-in exactly.
  function undoImport() {
    const u = lastImportRef.current
    if (!u) return
    setState((prev) => {
      const next = clone(prev)
      if (u.prevDay) next.days[u.date] = u.prevDay
      else delete next.days[u.date]
      next.weightLog = (next.weightLog || []).filter((w) => w.date !== u.date)
      if (u.hadW && u.prevW) next.weightLog.push(u.prevW)
      next.weightLog.sort((a, b) => a.date.localeCompare(b.date))
      saveLocal(next)
      return next
    })
    lastImportRef.current = null
    setPending(true)
    scheduleSync()
  }
  // Toggle a meal-prep checklist item — persists to day.prep[key][itemId].
  function togglePrep(key, itemId) {
    setState((prev) => {
      const next = clone(prev)
      next.days[today] = next.days[today] || defaultDay()
      const prep = { ...(next.days[today].prep || {}) }
      const grp = { ...(prep[key] || {}) }
      grp[itemId] = !grp[itemId]
      prep[key] = grp
      next.days[today].prep = prep
      next.days[today]._ts = Date.now()
      saveLocal(next)
      return next
    })
    setPending(true)
    scheduleSync()
  }
  function removeFood(idx) {
    setState((prev) => {
      const next = clone(prev)
      const food = [...(next.days[today]?.food || [])]
      food.splice(idx, 1)
      next.days[today].food = food
      next.days[today]._ts = Date.now()
      saveLocal(next); return next
    })
    setPending(true); scheduleSync()
  }
  // --- pantry stock: per-item level lives under profile.stock so it survives the
  // server merge (only profile/days/logs/pantry are preserved). ---
  function setStock(id, level) {
    setState((prev) => {
      const next = clone(prev)
      next.profile = { ...(next.profile || {}), stock: { ...(next.profile?.stock || {}), [id]: level } }
      saveLocal(next); return next
    })
    setPending(true); scheduleSync()
  }
  // Log a grocery haul: everything Low/Out flips to Stocked, and the haul date
  // resets the restock timer.
  function logHaul() {
    setState((prev) => {
      const next = clone(prev)
      const stock = { ...(next.profile?.stock || {}) }
      for (const k of Object.keys(stock)) if (stock[k] === 'low' || stock[k] === 'out') stock[k] = 'stocked'
      next.profile = { ...(next.profile || {}), stock, lastHaulDate: today }
      saveLocal(next); return next
    })
    setPending(true); scheduleSync()
  }
  // Persist the day's food location WITHOUT clearing the focus override (patch
  // resets override → focus would jump back to the coach's pick, e.g. skin).
  function setFoodLoc(loc) {
    setState((prev) => {
      const next = clone(prev)
      next.days[today] = next.days[today] || defaultDay()
      next.days[today].foodLoc = loc
      next.days[today]._ts = Date.now()
      saveLocal(next); return next
    })
    setPending(true); scheduleSync()
  }
  // Quick-add a brand-new food: creates a pantry item (provisional if no macros
  // yet — backfilled later) and logs it in one go.
  function addFood({ name, portion, kcal, protein, carbs, fat, fiber, sugar, group, loc }) {
    const useLoc = loc || day.foodLoc || defaultLocation(today)
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') + '_' + Date.now().toString(36)
    const item = { id, name, portion: portion || '1 serving', loc: useLoc, group: group || undefined,
      kcal: kcal || 0, protein: protein || 0, carbs: carbs || 0, fat: fat || 0, fiber: fiber || 0, sugar: sugar || 0,
      provisional: !((kcal || 0) > 0 || (protein || 0) > 0), custom: true }
    setState((prev) => {
      const next = clone(prev)
      next.pantry = [...(next.pantry || []), item]
      next.days[today] = next.days[today] || defaultDay()
      next.days[today].food = [...(next.days[today].food || []), entryFromItem(item, Date.now())]
      next.days[today]._ts = Date.now()
      saveLocal(next); return next
    })
    setPending(true); scheduleSync()
  }
  // Create or edit a customizable food built from parts (Hummus + Baguette). The
  // parts become adjustable mods; baseline macros = the sum at default amounts.
  // Pantry setup only — no auto-log (tap the chip to log it, adjusting parts then).
  // Editing a seed food stores an `edited` override that wins over the baked seed.
  function saveCustomFood({ name, group, loc, components }, editId = null) {
    const built = buildFromComponents(components || [])
    const b = built.base
    const fields = {
      name, loc: loc || day.foodLoc || defaultLocation(today), group: group || undefined,
      portion: (components || []).map((c) => c.name).filter(Boolean).join(' + ') || '1 serving',
      kcal: b.kcal, protein: b.protein, carbs: b.carbs, fat: b.fat, fiber: b.fiber, sugar: b.sugar,
      mods: built.mods, custom: true,
      provisional: !(b.kcal > 0 || b.protein > 0),
    }
    setState((prev) => {
      const next = clone(prev)
      next.pantry = next.pantry || []
      if (editId) {
        const i = next.pantry.findIndex((p) => p.id === editId)
        const merged = { ...(i >= 0 ? next.pantry[i] : {}), id: editId, ...fields, ...(isSeedFood(editId) ? { edited: true } : {}) }
        if (i >= 0) next.pantry[i] = merged
        else next.pantry.push(merged)
      } else {
        const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') + '_' + Date.now().toString(36)
        next.pantry.push({ id, ...fields })
      }
      next.days[today] = next.days[today] || defaultDay()
      next.days[today]._ts = Date.now()
      saveLocal(next); return next
    })
    setPending(true); scheduleSync()
  }
  // Wipe today's food log. Clears localStorage immediately; the bumped _ts means
  // the next sync overwrites the backend's day (day-level last-write-wins), so the
  // entries are gone from the Mac too once you're home/reachable.
  function resetFood() {
    setState((prev) => {
      const next = clone(prev)
      if (next.days[today]) { next.days[today].food = []; next.days[today]._ts = Date.now() }
      saveLocal(next); return next
    })
    setPending(true); scheduleSync()
  }
  // Reassign a logged item to a different meal (overrides the time-based auto-tag).
  function moveFood(idx, meal) {
    setState((prev) => {
      const next = clone(prev)
      const food = [...(next.days[today]?.food || [])]
      if (food[idx]) food[idx] = { ...food[idx], meal }
      next.days[today].food = food
      next.days[today]._ts = Date.now()
      saveLocal(next); return next
    })
    setPending(true); scheduleSync()
  }

  // Keystone habit on a trip: one tap logs the nightly minoxidil so the streak
  // and the hair goal don't quietly lapse while you're away.
  function markKeystone() { patch({ routines: { haircarePM: true, haircareAM: true } }) }

  const day = useMemo(() => (state ? { ...defaultDay(), ...(state.days?.[today] || {}) } : null), [state, today])
  if (!state || !day) return <Centered>…</Centered>

  const { profile } = state

  // Vacation mode: when today falls inside a trip range, the whole dashboard
  // flips to the away screen. Protect progress, enjoy deliberately, come back clean.
  const activeVac = activeVacation(state, today)
  if (activeVac) {
    return (
      <VacationView state={state} today={today} profile={profile} day={day} vac={activeVac}
        onLogFood={logFood} onRemoveFood={removeFood} onAddFood={addFood} onSaveCustom={saveCustomFood} onImportFood={importFoods}
        onSetLoc={setFoodLoc} onResetFood={resetFood} onMoveFood={moveFood} onToggleDietDone={() => patch({ dietClosed: !day.dietClosed })}
        onWater={(d) => { const n = Math.max(0, (day.water || 0) + d); patch({ water: n }, true); if (d > 0) logEvent('water', { count: n }) }}
        onKeystone={markKeystone} />
    )
  }
  const preTrip = upcomingVacation(state, today) // night-before nudge
  const ret = returnWindow(state, today)         // just-back re-entry window (hides weigh-ins)

  const navProps = {
    onHome: () => { setView('home'); setOverride(null); window.scrollTo({ top: 0, behavior: 'smooth' }) },
    onTrain: () => { setView('train'); setOverride(null); window.scrollTo({ top: 0 }) },
    onFood: () => { setView('food'); setOverride(null); window.scrollTo({ top: 0 }) },
    onProgress: () => { setView('review'); setOverride(null); window.scrollTo({ top: 0 }) },
    onMore: () => setMenuOpen(true),
  }
  const navActive = view === 'food' ? 'food' : view === 'train' ? 'train' : view === 'review' ? 'progress' : view === 'rewards' ? null : 'home'

  const r = day.routines, w = day.workout, meals = day.meals || {}
  // Today's training call, for the Train tile + movement focus card.
  const trainSession = buildSession(state, today)
  const sessionDone = w.session?.status === 'done'
  // Once today's session is done, label must reflect what was ACTUALLY trained
  // (e.g. a swap legs→push), not buildSession's next-up plan — buildSession
  // excludes today, so it keeps planning the upcoming day even after you finish.
  const doneLabel = sessionDone ? (w.session?.label || w.type || trainSession.label) : null
  const trainCall = {
    active: w.session?.status === 'active',
    done: sessionDone,
    rest: !sessionDone && trainSession.dayType === 'rest',
    label: doneLabel || trainSession.label || 'Rest',
    dayType: sessionDone ? (w.session?.dayType || trainSession.dayType) : trainSession.dayType,
    estMin: trainSession.dayType !== 'rest' ? estimateSessionMinutes(trainSession) : null,
    swaps: (trainSession.dayType !== 'rest' && w.session?.status !== 'active' && !sessionDone)
      ? swapOptions(state, today, trainSession.dayType) : [],
  }
  const skinDue = dueSummary(today, state)
  const lastSleep = lastNightSleep(state, today)
  const sleepConfirmDue = sleepNeedsConfirm(state, today, hour)
  const coach = buildCoach({ hour, minute, day, profile, skinDue, lastSleep, state, today })
  // The detail card shows only when you TAP an area — the coach's own suggestion
  // rides on the hero's CTA button instead, so the big card no longer auto-opens
  // and duplicates the coach + the Today row.
  const focus = override || null
  // Routines are only loggable in their window: morning 6 AM–12 PM, evening 6 PM–12 AM.
  const inAmWindow = hour >= 6 && hour < 12
  const inPmWindow = hour >= 18
  const skinLocked = !inAmWindow && !inPmWindow
  const skinSlot = inPmWindow ? 'pm' : 'am' // which routine the skin tap target opens
  const skinHint = hour < 6 ? 'Opens 6 AM' : 'Opens 6 PM' // shown only when locked
  // Time-aware emphasis (only while unlocked): 'urgent' (near bedtime, PM undone) >
  // 'attention' (it's the routine's window) > 'idle'.
  const skinSlotDone = skinSlot === 'am' ? r.skincareAM : r.skincarePM
  const skinSlotPending = skinSlot === 'am' ? skinDue.amPending : skinDue.pmPending
  let skinAttn = 'idle'
  if (!skinLocked && !skinSlotDone && skinSlotPending) {
    skinAttn = skinSlot === 'pm' && hour >= 22 ? 'urgent' : 'attention'
  }

  // Hair mirrors skin: AM/PM slots, window-gated, launches its own story flow.
  const hairSlot = inPmWindow ? 'pm' : 'am'
  const hairSlotDone = hairSlot === 'am' ? r.haircareAM : r.haircarePM
  const hairDueInfo = hairDue(today, state)
  let hairAttn = 'idle'
  if (!skinLocked && !hairSlotDone && (hairSlot === 'am' ? hairDueInfo.amPending : hairDueInfo.pmPending)) {
    hairAttn = hairSlot === 'pm' && hour >= 22 ? 'urgent' : 'attention'
  }

  // Movement goal depends on the day. Rest day → steps ARE the goal, so the ring
  // fills with steps. Training day → the lift is the goal (the ring is mostly
  // empty until trained); steps are only a small secondary contribution (≤30%),
  // so hitting steps alone never makes it look close to done.
  const trainedToday = w.did || w.session?.status === 'done'
  const stepTarget = profile.stepTarget || 10000
  const stepsIn = stepsHit(day, stepTarget) // binary: hit today's 10k or not
  const stepFrac = stepsIn ? 1 : 0
  const moveDone = trainCall.rest ? stepsIn : trainedToday
  const moveProgress = trainCall.rest ? stepFrac : 0.3 * stepFrac
  const waterTarget = profile.waterTarget || 8

  const proteinNow = Math.round(dayTotals(day).protein)
  const pRange = proteinRange(state)
  const proteinTgt = pRange.preferred // the ring fills toward the realistic target, not the too-high number
  const pStatus = proteinStatus(proteinNow, pRange)
  const slotWord = (s) => (s === 'pm' ? 'Evening' : 'Morning')
  const areas = [
    { id: 'skin', label: 'Skin', done: skinSlotDone, attn: skinAttn, locked: skinLocked && !skinSlotDone, hint: skinHint,
      sub: skinLocked ? skinHint : skinSlotDone ? 'Logged for today' : `${slotWord(skinSlot)} routine${skinDue.tonightActive && skinSlot === 'pm' ? ` · ${PRODUCT_BY_ID[skinDue.tonightActive]?.name || 'active'} tonight` : ''}` },
    { id: 'movement', label: 'Train', done: moveDone, progress: moveProgress, attn: w.session?.status === 'active' ? 'urgent' : 'idle',
      sub: w.session?.status === 'active' ? 'Session in progress' : moveDone ? (trainCall.rest ? 'Steps done — recovery day' : `${trainCall.label} logged`) : trainCall.rest ? 'Rest day — walk your 10k' : `${trainCall.label}${trainCall.estMin ? ` · ~${trainCall.estMin} min` : ''}` },
    { id: 'diet', label: 'Diet', done: !!day.dietClosed, progress: Math.min(1, proteinNow / proteinTgt),
      sub: day.dietClosed ? 'Closed for today'
        : pStatus === 'below-floor' ? `${proteinNow}g protein · floor ${pRange.floor}`
        : pStatus === 'acceptable' ? `${proteinNow}g · one serving to the ${pRange.preferred}g target`
        : pStatus === 'target-met' ? `${proteinNow}g protein · target met`
        : `${proteinNow}g protein` },
    { id: 'water', label: 'Water', done: (day.water || 0) >= waterTarget, progress: Math.min(1, (day.water || 0) / waterTarget),
      sub: `${day.water || 0} of ${waterTarget} glasses` },
    { id: 'hair', label: 'Hair', done: hairSlotDone, attn: hairAttn, locked: skinLocked && !hairSlotDone, hint: skinHint,
      sub: skinLocked ? skinHint : hairSlotDone ? 'Logged for today' : `${slotWord(hairSlot)} haircare` },
  ]

  // Fold the two "healthy inside" pillars into the thread — but only surface them
  // when they're actually relevant today (rest day or falling behind), so the
  // list stays a short list of what's next, not a wall of cards.
  const yogaDidToday = yogaDone(day)
  const yogaWeek = yogaSessionsInWindow(state.days || {}, today, 7)
  const yogaTarget = profile.yogaTargetPerWeek || 2
  // Only on rest days (when they're the point) or once done today — otherwise a
  // training day's thread stays short and about the lift, not padded with cards.
  if (yogaDidToday || trainCall.rest) {
    areas.push({ id: 'yoga', label: 'Mobility', done: yogaDidToday, attn: trainCall.rest && !yogaDidToday ? 'attention' : 'idle',
      sub: yogaDidToday ? 'Session done — recovery banked' : trainCall.rest ? 'Rest day — the best day for a full flow' : `${yogaWeek} of ${yogaTarget} sessions this week` })
  }
  const cardioWeek = cardioMinutesInWindow(state.days || {}, today, 7)
  // Ramp-aware: coming from zero, this week's fair target is the ramp step, not 150.
  const cardioTarget = rampTargetMin(state, today)
  const cardioHit = cardioWeek >= cardioTarget
  if (cardioHit || trainCall.rest) {
    areas.push({ id: 'cardio', label: 'Cardio', done: cardioHit, attn: trainCall.rest && !cardioHit ? 'attention' : 'idle',
      sub: cardioHit ? `${cardioWeek} min Zone 2 — target hit` : `${cardioWeek} of ${cardioTarget} min Zone 2 this week` })
  }

  const setWater = (delta) => { const n = Math.max(0, (day.water || 0) + delta); patch({ water: n }, true); if (delta > 0) logEvent('water', { count: n }) }

  // The coach hero's action button — same routing as tapping that Today row, so
  // the hero is self-sufficient (states the move AND does it) without the big
  // auto-opening detail card underneath.
  const doArea = (t) => {
    if (t === 'skin') setFlow(skinSlot)
    else if (t === 'hair') setHairFlow(hairSlot)
    else if (t === 'diet') { setView('food'); window.scrollTo({ top: 0 }) }
    else if (t === 'movement') { if (!trainCall.rest && !trainedToday) setTraining(true); else { setView('train'); window.scrollTo({ top: 0 }) } }
    else { setView('home'); setOverride(t) }
  }
  // A training day still to be done is started straight from the coach hero CTA
  // (the separate preview card was removed to keep the landing to four components).
  const heroCTA = coach.action?.target ? ({
    skin: `Start ${slotWord(skinSlot).toLowerCase()} skincare`,
    hair: 'Do your haircare',
    movement: trainCall.rest ? 'Mark your steps' : trainedToday ? 'Review your session' : `Start ${trainCall.label} session`,
    diet: 'Log your food',
    water: 'Log water',
  }[coach.action.target]) : null

  return (
    <>
    {booting && <Splash leaving={bootLeaving} />}
    <div className="mx-auto max-w-xl px-5 pb-24 pt-7 fade-in">
      <div className="mb-3 flex items-baseline justify-between">
        <span className="font-display text-lg font-semibold tracking-tight text-[#20201d]">localfit</span>
        <span className="text-[11px] uppercase tracking-[0.18em] text-[#a39c8d]">{prettyToday(today)}</span>
      </div>

      {saveFailed && (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-[#e0b4b4] bg-[#f7dede] px-3 py-2.5 text-[12px] text-[#8a2e2e]">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0"><path d="M12 9v4M12 17h.01" /><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></svg>
          <span className="min-w-0">
            Couldn't save your last change — this device's storage is full, so it's only in memory and will be lost if the app reloads.
            <button onClick={() => setBackupOpen(true)} className="ml-1 font-semibold underline">Export a backup now</button>, then free up space.
          </span>
        </div>
      )}
      {!saveFailed && (!lastBackup || Date.now() - lastBackup > 7 * 86400000) && (
        <button onClick={() => setBackupOpen(true)} className="mb-4 flex w-full items-center gap-2 rounded-xl border border-[#e7d4b6] bg-[#f7ecd6] px-3 py-2 text-left text-[12px] text-[#8a5a1e]">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5" /><path d="M12 15V3" />
          </svg>
          <span>{lastBackup ? "It's been a while — back up your data to Files so you don't lose it." : 'Your data lives only on this device. Tap to export a backup to Files.'}</span>
        </button>
      )}
      {preTrip && <PreTripBanner vac={preTrip} />}

      {/* HOME — the overview dashboard: dated phase, macro targets vs logged,
          today's checklist, and progress. The single at-a-glance surface. */}
      {view === 'home' && (
        <ProgramCenter state={state} profile={profile} today={today}
          trainSession={trainSession} trainCall={trainCall} trainedToday={trainedToday}
          onTrain={() => setView('train')} onArea={doArea} onEditTargets={() => setTargetsOpen(true)}
          onEditSchedule={() => setScheduleOpen(true)} onCardio={() => setCardioOpen(true)} onMobility={() => setYogaOpen(true)} />
      )}

      {/* FOOD — the dedicated nutrition page: today's meal plan + the full food
          logger (search / add / scan / AI / mark done) in one place. */}
      {view === 'food' && (
        <div className="space-y-4">
          <h1 className="font-display text-[26px] font-semibold tracking-tight text-[#20201d]">Food</h1>
          {profile.program
            ? <ProgramMealPlan state={state} profile={profile} today={today} onLogMeal={logPlannedMeal} onEdit={() => setMealPlanOpen(true)} onOpenFood={() => window.scrollTo({ top: 99999, behavior: 'smooth' })} onBrowse={() => setMealLibOpen(true)} onViewRecipe={() => setMealLibOpen(true)} />
            : (currentPhaseId(profile) >= 2 && <MealPlanCard state={state} today={today} onOpenFood={() => window.scrollTo({ top: 99999, behavior: 'smooth' })} />)}
          <DietCard state={state} dateIso={today} day={day}
            onLog={logFood} onRemove={removeFood} onAdd={addFood} onSaveCustom={saveCustomFood} onImport={importFoods} onLoc={setFoodLoc} onReset={resetFood} onMove={moveFood} onToggleDone={() => patch({ dietClosed: !day.dietClosed })} />
        </div>
      )}

      {/* TRAIN — the dedicated training page: today's session (start / resume /
          swap), skip + makeup, steps, and training progress. */}
      {view === 'train' && (
        <div className="space-y-4">
          <h1 className="font-display text-[26px] font-semibold tracking-tight text-[#20201d]">Train</h1>
          <FocusCard focus="movement" day={day} profile={profile} hour={hour} weightLog={state.weightLog || []}
            state={state} dateIso={today}
            onStepsDone={setStepsDone} onCardio={() => setCardioOpen(true)}
            onStartTrain={() => setTraining(true)} train={trainCall}
            onSwapDay={(dt) => { setPendingSwap(dt); setTraining(true) }}
            onSkipMove={skipMove} onUndoSkipMove={undoSkipMove} onReflect={logReflection}
            onStartHair={(slot) => setHairFlow(slot)}
            onLogFood={logFood} onRemoveFood={removeFood} onAddFood={addFood} onSaveCustom={saveCustomFood} onImportFood={importFoods} onSetLoc={setFoodLoc} onResetFood={resetFood} onMoveFood={moveFood} onToggleDietDone={() => patch({ dietClosed: !day.dietClosed })}
            onWater={setWater} onWeight={saveWeight} />
        </div>
      )}

      {/* PROGRESS — the coach's review: pace, trends, and what to adjust. */}
      {view === 'review' && (
        <div className="space-y-4">
          <h1 className="font-display text-[26px] font-semibold tracking-tight text-[#20201d]">Progress</h1>
          <ReviewView state={state} today={today} onApply={updateProfile} />
        </div>
      )}

      {/* REWARDS — streak-based leisure ladder (reached from the More menu). */}
      {view === 'rewards' && (
        <div className="space-y-4">
          <h1 className="font-display text-[26px] font-semibold tracking-tight text-[#20201d]">Rewards</h1>
          <RewardsSection state={state} profile={profile} today={today} onClaim={claimReward} />
        </div>
      )}

      {/* "More" menu — the command center, every secondary feature, and the
          header actions, all off the minimal landing. Opened from the header. */}
      {menuOpen && createPortal(
        <div className="fixed inset-0 z-[70] overflow-y-auto overscroll-none bg-[#f1ede4] fade-in">
          <div className="mx-auto w-full max-w-xl px-5 pb-16">
            <div className="sticky top-0 z-10 -mx-5 flex items-center justify-between border-b border-[#e6dfd0] bg-[#f1ede4] px-5 py-4">
              <h2 className="font-display text-[22px] font-semibold text-[#23211c]">More</h2>
              <button onClick={() => setMenuOpen(false)} aria-label="Close" className="text-[26px] leading-none text-[#a39c8d] active:scale-90">×</button>
            </div>

            {(() => {
        const checkin = weeklyCheckin(state, today)
        const dietDoneToday = !!day.dietClosed
        const statusTiles = [
          { key: 'skin', label: 'Skin', done: skinSlotDone, attn: skinAttn, locked: skinLocked && !skinSlotDone, sub: skinLocked ? skinHint : skinSlotDone ? 'Done' : slotWord(skinSlot), onTap: () => (skinLocked && !skinSlotDone ? null : setFlow(skinSlot)) },
          { key: 'hair', label: 'Hair', done: hairSlotDone, attn: hairAttn, locked: skinLocked && !hairSlotDone, sub: skinLocked ? skinHint : hairSlotDone ? 'Done' : slotWord(hairSlot), onTap: () => (skinLocked && !hairSlotDone ? null : setHairFlow(hairSlot)) },
          { key: 'diet', label: 'Diet', done: dietDoneToday, sub: dietDoneToday ? 'Closed' : `${proteinNow}g protein`, onTap: () => setView('food') },
        ]
        const alertTiles = [
          sleepConfirmDue && lastSleep ? { label: 'Confirm sleep', attn: 'attention', sub: lastSleep.minutes != null ? fmtDuration(lastSleep.minutes) : 'Tap to log', onTap: () => setSleepOpen(true) } : null,
          prepForDay(today) ? { label: prepForDay(today).title.replace(' meal prep', ' prep'), sub: 'Checklist', onTap: () => setPrepOpen(true) } : null,
          checkin.due && checkin.findings.length > 0 ? { label: 'Weekly check-in', attn: 'attention', sub: `${checkin.findings.length} to review`, onTap: () => setCheckinOpen(true) } : null,
        ].filter(Boolean)
        const toolTiles = [
          { key: 'review', label: "Coach's review", sub: 'Progress & pace', onTap: () => setView('review') },
          { key: 'dayplan', label: 'Plan my day', sub: 'AI day plan', onTap: () => setDayPlanOpen(true) },
          { key: 'import', label: 'Import', sub: 'From ChatGPT', onTap: () => setImportOpen(true) },
          { key: 'weight', label: 'Weigh in', sub: 'Log weight', onTap: () => { setView('home'); setOverride('weight') } },
          { key: 'supps', label: 'Supplements', sub: 'Your stack', onTap: () => setManageSupps(true) },
          { key: 'bodyfat', label: 'Body fat', sub: 'Estimate', onTap: () => setBfOpen(true) },
          { key: 'metabolism', label: 'Metabolism', sub: 'Measured TDEE', onTap: () => setMetabOpen(true) },
          { key: 'diary', label: 'Diary', sub: 'History', onTap: () => setDiaryOpen(true) },
          { key: 'lifts', label: 'Lifts', sub: 'PRs', onTap: () => setLiftsOpen(true) },
          { key: 'recipes', label: 'Recipes', sub: 'Library', onTap: () => setMealLibOpen(true) },
          { key: 'groceries', label: 'Groceries', sub: lowCount(state) ? `${lowCount(state)} to restock` : 'Pantry', onTap: () => setGroceriesOpen(true) },
          { key: 'rewards', label: 'Rewards', sub: 'Streaks', onTap: () => setView('rewards') },
          { key: 'share', label: 'Share', sub: "Today's card", onTap: () => setShareOpen(true) },
          { key: 'backup', label: 'Backup', sub: 'Export data', onTap: () => setBackupOpen(true) },
          { key: 'schedule', label: 'Schedule', sub: 'Weekly split', onTap: () => setScheduleOpen(true) },
          { key: 'audit', label: 'Day audit', sub: 'Clean up data', onTap: () => setAuditOpen(true) },
        ]
        const byKey = {}
        for (const t of [...statusTiles, ...alertTiles, ...toolTiles]) if (t.key) byKey[t.key] = t
        const groups = [
          { title: 'Today', tiles: [...statusTiles, ...alertTiles] },
          { title: 'Food', keys: ['recipes', 'groceries', 'import'] },
          { title: 'Body', keys: ['weight', 'bodyfat', 'metabolism', 'lifts'] },
          { title: 'Plan & tools', keys: ['review', 'dayplan', 'diary', 'supps', 'rewards'] },
          { title: 'Data', keys: ['share', 'backup', 'schedule', 'audit'] },
        ]
        // Tapping any tile closes the menu first, then runs its action (so an
        // inline food/weight card lands on the now-visible landing).
        const Tile = ({ t }) => (
          <button onClick={() => { if (t.locked && !t.onTap) return; setMenuOpen(false); t.onTap && t.onTap() }} disabled={t.locked && !t.onTap}
            className={`flex flex-col items-start gap-0.5 rounded-2xl border px-3 py-2.5 text-left transition active:scale-[0.98] ${t.attn === 'attention' ? 'border-[#e0c9a8] bg-[#f7ecd6]' : 'border-[#e6dfd0] bg-[#fbf9f3]'} ${t.locked ? 'opacity-60' : 'hover:bg-[#f4f1e8]'}`}>
            <span className="flex w-full items-center gap-1.5">
              {typeof t.done === 'boolean' && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${t.done ? 'bg-[#3d4a32]' : t.attn === 'attention' ? 'bg-[#c58a2a]' : 'bg-[#cfc7b5]'}`} />}
              <span className="truncate text-[13px] font-semibold text-[#23211c]">{t.label}</span>
            </span>
            <span className="truncate text-[11px] text-[#8a8474]">{t.sub}</span>
          </button>
        )
        return (
          <section className="mt-6">
            <div className="flex flex-col gap-4">
              {groups.map((g) => {
                const tiles = g.tiles || g.keys.map((k) => byKey[k]).filter(Boolean)
                if (!tiles.length) return null
                return (
                  <div key={g.title}>
                    <p className="mb-1.5 text-[11px] font-medium tracking-wide text-[#b0a994]">{g.title}</p>
                    <div className="grid grid-cols-3 gap-2">{tiles.map((t) => <Tile key={`${g.title}_${t.key || t.label}`} t={t} />)}</div>
                  </div>
                )
              })}
            </div>
          </section>
        )
      })()}
          </div>
        </div>,
        document.body
      )}

      {/* Inline detail card for secondary actions (weigh-in, water, hair) tapped
          from the More menu — shown on Home only; Food/Train have their own pages. */}
      {focus && view === 'home' && (
        <div key={focus} ref={(el) => { if (el) requestAnimationFrame(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' })) }} className="focus-swap mt-5 scroll-mt-4">
          <FocusCard
            focus={focus} day={day} profile={profile} hour={hour} weightLog={state.weightLog || []}
            state={state} dateIso={today}
            onStepsDone={setStepsDone}
            onStartTrain={() => setTraining(true)} train={trainCall}
            onSwapDay={(dt) => { setPendingSwap(dt); setTraining(true) }}
            onSkipMove={skipMove} onUndoSkipMove={undoSkipMove} onReflect={logReflection}
            onStartHair={(slot) => setHairFlow(slot)}
            onLogFood={logFood} onRemoveFood={removeFood} onAddFood={addFood} onSaveCustom={saveCustomFood} onImportFood={importFoods} onSetLoc={setFoodLoc} onResetFood={resetFood} onMoveFood={moveFood} onToggleDietDone={() => patch({ dietClosed: !day.dietClosed })}
            onWater={setWater}
            onWeight={saveWeight} />
        </div>
      )}

      {view === 'home' && <p className="mt-9 text-center text-[12px] text-[#a39c8d]">Consistency over intensity. One step at a time.</p>}

      {dayPlanOpen && <DayPlanModal state={state} today={today} onSave={(plan) => { saveDayPlan(plan); setDayPlanOpen(false) }} onClose={() => setDayPlanOpen(false)} />}

      {flow && (
        <SkincareFlow
          slot={flow} dateIso={today} state={state}
          onComplete={completeRoutine}
          onClose={() => setFlow(null)}
          onManage={() => { setFlow(null); setManageProducts(true) }} />
      )}
      {training && (
        <TrainFlow
          dateIso={today} state={state} hour={hour} minute={minute}
          onPersist={writeSession} onSwap={oweDay} swapTo={pendingSwap} autoTailor={autoTailor}
          onClose={() => { setTraining(false); setPendingSwap(null); setAutoTailor(false) }} />
      )}
      {hairFlow && (
        <HairFlow
          slot={hairFlow} dateIso={today} state={state}
          onComplete={completeHairRoutine}
          onClose={() => setHairFlow(null)} />
      )}
      {yogaOpen && (
        <YogaFlow
          state={state} defaultSession={trainCall.rest ? 'full30' : 'mobility10'}
          onComplete={saveYoga} onClose={() => setYogaOpen(false)} />
      )}
      {cardioOpen && (
        <CardioFlow profile={profile} trend={restingHrTrend(state, today)} onComplete={saveCardio}
          onSetAge={(age) => updateProfile({ age })} onLogHr={saveRestingHr} onClose={() => setCardioOpen(false)} />
      )}
      {backupOpen && (
        <BackupSheet lastBackup={lastBackup} pending={pending} onExport={exportData} onImport={importData} onClose={() => setBackupOpen(false)} />
      )}
      {manageSupps && (
        <SuppsModal profile={profile} onClose={() => setManageSupps(false)}
          onSave={({ enabled, custom }) => { updateProfile({ supps: { enabled, custom } }); setManageSupps(false) }} />
      )}
      {targetsOpen && (
        <TargetsModal profile={profile} onClose={() => setTargetsOpen(false)}
          onSave={(targets) => { updateProfile({ targets }); setTargetsOpen(false) }} />
      )}
      {scheduleOpen && (
        <ScheduleModal profile={profile} onClose={() => setScheduleOpen(false)}
          onSave={(weeklySchedule) => { updateProfile({ weeklySchedule }); setScheduleOpen(false) }} />
      )}
      {metabOpen && (
        <MetabolismModal state={state} today={today} onClose={() => setMetabOpen(false)}
          onCalibrate={(patch) => { updateProfile(patch); setMetabOpen(false) }}
          onSetTarget={(kcal) => updateProfile({ targets: { ...(profile.targets || {}), kcal } })} />
      )}
      {mealPlanOpen && (
        <MealPlanModal profile={profile} today={today} onClose={() => setMealPlanOpen(false)}
          onSave={(mealPlan) => { updateProfile({ mealPlan }); setMealPlanOpen(false) }} />
      )}
      {importOpen && (
        <ImportModal today={today} state={state} onClose={() => setImportOpen(false)}
          onImport={doImport} onUndo={undoImport} />
      )}
      {prepOpen && prepForDay(today) && createPortal(
        <div className="fixed inset-0 z-[60] flex items-end justify-center overflow-y-auto bg-black/40 p-3 sm:items-center fade-in" onClick={() => setPrepOpen(false)}>
          <div className="w-full max-w-md" onClick={(e) => e.stopPropagation()}>
            <PrepCard prep={prepForDay(today)} done={day.prep?.[prepForDay(today).key] || {}} onToggle={togglePrep} onGroceries={() => { setPrepOpen(false); setGroceriesOpen(true) }} />
          </div>
        </div>, document.body)}
      {checkinOpen && createPortal(
        <div className="fixed inset-0 z-[60] flex items-end justify-center overflow-y-auto bg-black/40 p-3 sm:items-center fade-in" onClick={() => setCheckinOpen(false)}>
          <div className="w-full max-w-md" onClick={(e) => e.stopPropagation()}>
            <CheckinCard checkin={weeklyCheckin(state, today)}
              onApply={(changes) => { updateProfile({ ...changes, lastCheckin: today }); setCheckinOpen(false) }}
              onDismiss={() => { updateProfile({ lastCheckin: today }); setCheckinOpen(false) }} />
          </div>
        </div>, document.body)}
      {manageProducts && (
        <ProductsModal profile={profile} onClose={() => setManageProducts(false)}
          onSave={(owned) => { updateProfile({ skincare: { ...profile.skincare, ownedProducts: owned } }); setManageProducts(false) }}
          onSensitive={(v) => updateProfile({ skincare: { ...profile.skincare, sensitive: v } })} />
      )}
      {foodReview && (
        <FoodReview state={state} dateIso={today} day={day} proteinTarget={profile.proteinTarget || PROTEIN_TARGET_DEFAULT}
          onRemove={removeFood} onReset={resetFood} onMove={moveFood} onClose={() => setFoodReview(false)} />
      )}
      {liftsOpen && <LiftsView state={state} today={today} onClose={() => setLiftsOpen(false)} />}
      {diaryOpen && <DiaryView state={state} profile={profile} today={today} onClose={() => setDiaryOpen(false)} />}
      {recipesOpen && <RecipeFlow state={state} dateIso={today} initialRecipeId={typeof recipesOpen === 'string' ? recipesOpen : null} onLog={logFood} onClose={() => setRecipesOpen(false)} />}
      {mealLibOpen && <MealLibrary state={state} profile={profile} today={today} onLog={logRecipe} onToggleFav={toggleFavRecipe} onSaveRecipe={saveRecipe} onDeleteRecipe={deleteRecipe} onClose={() => setMealLibOpen(false)} />}
      {auditOpen && <DayAuditModal state={state} profile={profile} onRun={runCompleteness} onSetRules={setCompletenessRules} onClose={() => setAuditOpen(false)} />}
      {groceriesOpen && <GroceriesView state={state} today={today} onStock={setStock} onHaul={logHaul} onClose={() => setGroceriesOpen(false)} />}

      {journeyView && (
        <JourneyView jkey={journeyView} state={state} today={today} profile={profile}
          onBack={() => setJourneyView(null)}
          tools={journeyTools(journeyView, { skinSlot, low: lowCount(state), latestBf: (state.bodyFatLog || []).length,
            onStartSkin: () => setFlow(skinSlot), onProducts: () => setManageProducts(true), onSupps: () => setManageSupps(true),
            onEstimate: () => setBfOpen(true), onLifts: () => setLiftsOpen(true), onRecipes: () => setRecipesOpen(true),
            onGroceries: () => setGroceriesOpen(true), onSleep: () => setSleepOpen(true), onPhotos: () => setPhotosOpen(true) })} />
      )}
      {bfOpen && (
        <BodyFatFlow profile={profile} onClose={() => setBfOpen(false)}
          onSave={(pct, patch) => { saveBodyFat(pct); updateProfile(patch); setBfOpen(false) }} />
      )}
      {shareOpen && <ShareCard state={state} today={today} profile={profile} onClose={() => setShareOpen(false)} />}
      {photosOpen && <ProgressPhotos state={state} today={today} onClose={() => setPhotosOpen(false)} />}
      {sleepOpen && (
        <SleepModal current={lastSleep} onClose={() => setSleepOpen(false)}
          onSave={(sleep) => { saveSleep(sleep); setSleepOpen(false) }} />
      )}
    </div>
    {!overlayOpen && <BottomNav active={navActive} {...navProps} />}
    </>
  )
}

// Day audit — gives the app (and the owner) explicit context on which logged
// days are actually usable. Shows the complete/incomplete/empty breakdown, lets
// the owner tune which dimensions a "complete day" must have, and runs the
// non-destructive marking migration (optionally pruning truly-empty days).
function DayAuditModal({ state, profile, onRun, onSetRules, onClose }) {
  const [result, setResult] = useState(null)
  const [confirmPrune, setConfirmPrune] = useState(false)
  const scan = useMemo(() => scanDays(state, profile), [state, profile])
  const rules = resolveRules(profile)
  const expected = new Set(scan.tracked)

  const toggleDim = (key) => {
    const req = new Set(rules.require)
    const ign = new Set(rules.ignore)
    if (expected.has(key)) { ign.add(key); req.delete(key) }       // was counted → ignore it
    else { req.add(key); ign.delete(key) }                          // was ignored → count it
    onSetRules({ require: [...req], ignore: [...ign] })
    setResult(null)
  }

  const runMark = () => { const r = onRun({}); setResult(r ? `Marked ${r.changed} day${r.changed === 1 ? '' : 's'} — ${r.summary.complete} complete, ${r.summary.incomplete} incomplete, ${r.summary.empty} empty.` : null); setConfirmPrune(false) }
  const runPrune = () => { const r = onRun({ pruneEmpty: true }); setResult(r ? `Removed ${r.pruned} empty day${r.pruned === 1 ? '' : 's'}; marked the rest.` : null); setConfirmPrune(false) }

  const stat = (n, label, tone) => (
    <div className={`flex-1 rounded-2xl border px-3 py-3 text-center ${tone}`}>
      <div className="font-display text-[26px] font-semibold leading-none">{n}</div>
      <div className="mt-1 text-[11px] uppercase tracking-[0.14em]">{label}</div>
    </div>
  )

  return createPortal(
    <div className="fixed inset-0 z-[70] overflow-y-auto overscroll-none bg-[#f1ede4] fade-in">
      <div className="mx-auto w-full max-w-xl px-5 pb-16">
        <div className="sticky top-0 z-10 -mx-5 flex items-center justify-between border-b border-[#e6dfd0] bg-[#f1ede4] px-5 py-4">
          <h2 className="font-display text-[22px] font-semibold text-[#23211c]">Day audit</h2>
          <button onClick={onClose} aria-label="Close" className="text-[26px] leading-none text-[#a39c8d] active:scale-90">×</button>
        </div>

        <p className="mt-4 text-[13px] leading-relaxed text-[#6f6a5d]">
          Across your {scan.total} logged day{scan.total === 1 ? '' : 's'}, here's what the app can actually use.
          A day counts as complete when it has the dimensions you normally track.
        </p>

        <div className="mt-4 flex gap-2">
          {stat(scan.tally.complete, 'Complete', 'border-[#cdd6bd] bg-[#eef0e6] text-[#3d4a32]')}
          {stat(scan.tally.incomplete, 'Incomplete', 'border-[#e0c9a8] bg-[#f7ecd6] text-[#8a5a1e]')}
          {stat(scan.tally.empty, 'Empty', 'border-[#e0d9c9] bg-[#f4f1e8] text-[#8a8474]')}
        </div>

        <h3 className="mt-7 text-[11px] font-medium uppercase tracking-[0.18em] text-[#a39c8d]">What counts as a complete day</h3>
        <p className="mt-1 text-[12px] leading-snug text-[#8a8474]">Learned from your history. Tap a row to force it in or out of the definition.</p>
        <div className="mt-2.5 flex flex-col gap-1.5">
          {DIMENSIONS.map((dim) => {
            const pct = Math.round((scan.coverage[dim.key] || 0) * 100)
            const on = expected.has(dim.key)
            const forced = rules.require.includes(dim.key)
            const muted = rules.ignore.includes(dim.key)
            return (
              <button key={dim.key} onClick={() => toggleDim(dim.key)}
                className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-left active:scale-[0.99] ${on ? 'border-[#cdd6bd] bg-[#fbfcf8]' : 'border-[#e6dfd0] bg-[#f4f1e8] opacity-70'}`}>
                <span className="flex items-center gap-2.5">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${on ? 'bg-[#3d4a32]' : 'bg-[#cfc7b5]'}`} />
                  <span className="text-[14px] font-medium text-[#23211c]">{dim.label}</span>
                  {forced && <span className="rounded-full bg-[#e3ead5] px-1.5 py-0.5 text-[10px] font-semibold text-[#3d4a32]">required</span>}
                  {muted && <span className="rounded-full bg-[#ebe6da] px-1.5 py-0.5 text-[10px] font-semibold text-[#8a8474]">ignored</span>}
                </span>
                <span className="text-[12px] tabular-nums text-[#8a8474]">{pct}% of days · {on ? 'counts' : 'ignored'}</span>
              </button>
            )
          })}
        </div>

        {scan.incompleteDays.length > 0 && (
          <>
            <h3 className="mt-7 text-[11px] font-medium uppercase tracking-[0.18em] text-[#a39c8d]">Incomplete days ({scan.incompleteDays.length})</h3>
            <div className="mt-2.5 flex flex-col gap-1.5">
              {scan.incompleteDays.slice(0, 40).map((d) => (
                <div key={d.date} className="flex items-center justify-between rounded-xl border border-[#e6dfd0] bg-[#fbf9f3] px-3.5 py-2.5">
                  <span className="text-[13px] font-medium text-[#3a362c]">{d.date}</span>
                  <span className="text-[12px] text-[#8a5a1e]">missing {d.missing.map(labelFor).join(', ')}</span>
                </div>
              ))}
              {scan.incompleteDays.length > 40 && <p className="px-1 text-[12px] text-[#a39c8d]">+{scan.incompleteDays.length - 40} more</p>}
            </div>
          </>
        )}

        {result && <p className="mt-6 rounded-xl border border-[#cdd6bd] bg-[#eef0e6] px-3.5 py-2.5 text-[13px] text-[#3d4a32]">{result}</p>}

        <div className="mt-6 flex flex-col gap-2.5">
          <button onClick={runMark} className="w-full rounded-full bg-[#3d4a32] px-5 py-3.5 text-[15px] font-semibold text-[#f4f1e8] active:scale-[0.98]">
            Mark all {scan.total} days
          </button>
          <p className="px-1 text-[12px] leading-snug text-[#8a8474]">Tags each day complete / incomplete / empty so trends and the metabolism read can skip half-logged days. Nothing is deleted.</p>

          {scan.tally.empty > 0 && (
            confirmPrune ? (
              <div className="rounded-xl border border-[#e0b4b4] bg-[#f7dede] px-3.5 py-3">
                <p className="text-[13px] text-[#8a2e2e]">Delete {scan.tally.empty} empty day{scan.tally.empty === 1 ? '' : 's'} with no logged data? This can't be undone here.</p>
                <div className="mt-2.5 flex gap-2">
                  <button onClick={runPrune} className="flex-1 rounded-full bg-[#8a2e2e] px-4 py-2.5 text-[13px] font-semibold text-[#f7ece6] active:scale-[0.98]">Delete them</button>
                  <button onClick={() => setConfirmPrune(false)} className="flex-1 rounded-full border border-[#d8c0c0] px-4 py-2.5 text-[13px] font-medium text-[#8a5a5a] active:scale-95">Keep</button>
                </div>
              </div>
            ) : (
              <button onClick={() => setConfirmPrune(true)} className="w-full rounded-full border border-[#d8c0c0] bg-[#faf0ee] px-5 py-3 text-[14px] font-semibold text-[#8a2e2e] active:scale-[0.98]">
                Delete {scan.tally.empty} empty day{scan.tally.empty === 1 ? '' : 's'}
              </button>
            )
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}

function Splash({ leaving }) {
  return (
    <div className={`fixed inset-0 z-[60] flex flex-col items-center justify-center bg-[#f1ede4] ${leaving ? 'splash-out' : ''}`}>
      <span className="font-display text-[40px] font-semibold tracking-tight text-[#23291f] splash-word">localfit</span>
      <span className="splash-rule mt-3 h-px w-16 bg-[#c2b9a3]" />
    </div>
  )
}

/* ---------- the focused step ---------- */
const FOCUS_TITLE = { skin: 'Skin care', movement: 'Training', hair: 'Hair care', diet: 'Today’s food', water: 'Hydration', weight: 'Weigh in' }
const MEAL_AFTER = { breakfast: 5, lunch: 11, dinner: 16 }

// The make-up reminder: what you owe and how you'll pay it back. Only shows
// when there's an outstanding movement debt (from an owed skip or short days).
function MoveMakeupCard({ acc }) {
  if (!acc?.hasDebt) return null
  return (
    <div className="rounded-2xl border border-[#e7d4b6] bg-[#f7ecd6] p-3.5">
      <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#8a5a1e]">Make-up owed</p>
      <ul className="mt-1.5 space-y-1.5">
        {acc.items.map((it, i) => (
          <li key={i} className="flex gap-2 text-[13px] leading-snug text-[#6b5326]">
            <span className="mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c9742e]" />
            <span>{it.text}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

// Skip today's lift or walk with a reason. The reason decides whether a make-up
// is owed (handled downstream); here it just records the skip or shows the
// resulting state with an undo.
function MoveSkip({ kind, skip, planned, onSkip, onUndo, onReflect }) {
  const [picking, setPicking] = useState(false)
  const [reflecting, setReflecting] = useState(false)
  const what = kind === 'gym' ? "today's lift" : "today's walk"
  const domain = kind === 'gym' ? 'train' : 'steps'
  if (skip) {
    return (
      <div className="rounded-xl border border-[#e6dfd0] bg-[#f3efe6] px-3 py-2 text-[12px] leading-snug text-[#6f6a5d]">
        <span className="font-semibold text-[#4a463c]">{kind === 'gym' ? 'Lift' : 'Walk'} skipped</span> · {skip.label}. {skip.owed
          ? (kind === 'gym' ? 'Make-up queued — your next session runs harder.' : "Added to this week's step balance.")
          : 'No make-up owed — recovery counts.'}
        {skip.detail && <span className="block mt-1 text-[#8a8474] italic">"{skip.detail}"</span>}
        {skip.adjustment && <span className="block mt-0.5 text-[#7d8a5f]">Next time: {skip.adjustment}</span>}
        <button onClick={() => onUndo(kind)} className="mt-0.5 font-medium text-[#7d8a5f] underline underline-offset-2 active:opacity-70">Undo</button>
      </div>
    )
  }
  if (!picking) {
    return (
      <button onClick={() => setPicking(true)} className="text-[12px] font-medium text-[#8a8474] underline underline-offset-2 active:opacity-70">
        Can't do {what}?
      </button>
    )
  }
  return (
    <div className="rounded-xl border border-[#e6dfd0] bg-[#fbf9f3] p-3">
      <p className="text-[12px] text-[#6f6a5d]">Why skip {what}?</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {SKIP_REASONS.map((r) => (
          <button key={r.id} onClick={() => { onSkip(kind, r.id); setPicking(false) }}
            className="rounded-full border border-[#d8d1c2] bg-white px-3 py-1.5 text-[12px] font-medium text-[#4a463c] active:scale-95">
            {r.label}
          </button>
        ))}
      </div>
      {onReflect && (
        <button onClick={() => setReflecting(true)} className="mt-2.5 flex items-center gap-1.5 text-[12px] font-semibold text-[#3d4a32] active:opacity-70">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l1.6 4L18 8l-4 1.4L12 13l-1.6-3.6L6 8l4.4-1zM18 14l.9 2 2.1.9-2.1.9L18 20l-.9-2.2-2.1-.9 2.1-.9z" /></svg>
          It's complicated — talk it through with AI →
        </button>
      )}
      <button onClick={() => setPicking(false)} className="mt-2 block text-[12px] text-[#8a8474] active:opacity-70">Cancel</button>
      {reflecting && (
        <ReflectModal domain={domain} planned={planned}
          onSave={(r) => { onReflect({ ...r, domain }); setReflecting(false); setPicking(false) }}
          onClose={() => setReflecting(false)} />
      )}
    </div>
  )
}

// The AI reflection round-trip: copy a prompt, talk to an LLM about why something
// slipped, paste the JSON back. Used for skips (train/steps) and any other miss.
function ReflectModal({ domain, planned, onSave, onClose }) {
  const prompt = useMemo(() => buildReflectionPrompt(domain, planned), [domain, planned])
  const [copied, setCopied] = useState(false)
  const [paste, setPaste] = useState('')
  const parsed = useMemo(() => (paste.trim() ? parseReflection(paste, domain) : null), [paste, domain])
  useEffect(() => {
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])
  const copyPrompt = async () => {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(prompt)
      else { const ta = document.createElement('textarea'); ta.value = prompt; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove() }
      setCopied(true); setTimeout(() => setCopied(false), 1600)
    } catch { /* ignore */ }
  }
  const r = parsed?.ok ? parsed.reflection : null
  return createPortal(
    <div className="fixed inset-0 z-[60] flex flex-col overflow-hidden overscroll-none bg-[#f1ede4] sk-takeover-in">
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col overflow-y-auto px-5 pt-6 pb-8">
        <button onClick={onClose} className="mb-4 inline-flex items-center gap-1 text-sm font-medium text-[#6f6a5d]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>Back
        </button>
        <h1 className="font-display text-[24px] font-semibold text-[#23211c]">What got in the way?</h1>
        <p className="mt-1 text-[13px] leading-snug text-[#8a8474]">Copy the prompt, talk it through with ChatGPT or Claude in plain language, then paste its reply back. Capturing the real reason is how we spot the pattern.</p>

        <div className="mt-4 rounded-2xl border border-[#cdd4bb] bg-[#eef0e6] px-4 py-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#6b7355]">Step 1 · the prompt</p>
          <p className="mt-1 text-[12.5px] leading-snug text-[#33413a]">It'll ask about what happened and hand back a short structured note — including whether this is a make-up you owe or genuine recovery.</p>
          <button onClick={copyPrompt} className="mt-2.5 w-full rounded-full bg-[#3d4a32] px-4 py-2.5 text-[13px] font-semibold text-[#f4f1e8] active:scale-[0.99]">{copied ? 'Copied!' : 'Copy the prompt'}</button>
        </div>

        <div className="mt-5 flex items-center justify-between">
          <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#a39c8d]">Step 2 · paste the AI's reply</p>
          {paste && <button onClick={() => setPaste('')} className="text-[12px] font-medium text-[#8a5a1e] active:opacity-70">Clear</button>}
        </div>
        <textarea value={paste} onChange={(e) => setPaste(e.target.value)} rows={5} placeholder='Paste the JSON the AI replies with — e.g. {"category":"ate-too-close", ...}'
          className="mt-2 w-full resize-y rounded-2xl border border-[#ddd5c5] bg-white px-3.5 py-3 text-[13px] text-[#23211c] outline-none focus:border-[#3d4a32]" />
        {parsed && !parsed.ok && <p className="mt-2 text-[12px] text-[#8a2e2e]">{parsed.error}</p>}

        {r && (
          <div className="mt-3 rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="rounded-full bg-[#eef0e6] px-2.5 py-0.5 text-[11px] font-semibold text-[#3d4a32]">{r.label}</span>
              <span className={`text-[11px] font-semibold uppercase tracking-wide ${r.owed ? 'text-[#8a5a1e]' : 'text-[#5b6745]'}`}>{r.owed ? 'Make-up owed' : 'Recovery — forgiven'}</span>
            </div>
            {r.detail && <p className="mt-2 text-[13px] leading-snug text-[#33322c]">"{r.detail}"</p>}
            {r.adjustment && <p className="mt-2 text-[12.5px] leading-snug text-[#6b7355]"><span className="font-semibold">Next time:</span> {r.adjustment}</p>}
            <button onClick={() => onSave(r)} className="mt-3 w-full rounded-full bg-[#3d4a32] px-4 py-3 text-[14px] font-semibold text-[#f4f1e8] active:scale-[0.99]">Save this reason</button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

// --- vacation mode ----------------------------------------------------------
// The away screen: warm permission, a banked trip budget that burns down, the
// same search-first logger (NYC picks first), the one keystone habit, hydration,
// and a frozen-streak assurance. Strict targets/scores/weigh-ins are suspended.
function VacationView({ state, today, profile, day, vac, onLogFood, onRemoveFood, onAddFood, onSaveCustom, onImportFood, onSetLoc, onResetFood, onMoveFood, onToggleDietDone, onWater, onKeystone }) {
  const b = vacationBudget(state, today, vac)
  const streak = currentStreak(state.days || {}, today, profile)
  const hairDone = day.routines?.haircarePM || day.routines?.haircareAM
  const water = day.water || 0, wTarget = profile.waterTarget || 8
  const pct = b?.budget ? Math.min(100, Math.round((b.spent / b.budget) * 100)) : 0
  return (
    <div className="mx-auto max-w-xl px-5 pb-16 pt-7 fade-in">
      <div className="mb-3 flex items-baseline justify-between">
        <span className="font-display text-lg font-semibold tracking-tight text-[#20201d]">localfit</span>
        <span className="flex items-center gap-1.5 rounded-full border border-[#cdd4bb] bg-[#eef0e6] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#3d4a32]">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17.8 19.2 16 11l3.5-3.5A2.12 2.12 0 0 0 16.5 4.5L13 8 4.8 6.2a1 1 0 0 0-.9 1.7l6.1 4-1.6 3.4-2.4-.5a1 1 0 0 0-.9 1.6l2 2 2 2a1 1 0 0 0 1.6-.9l-.5-2.4 3.4-1.6 4 6.1a1 1 0 0 0 1.7-.9Z" /></svg>
          On vacation
        </span>
      </div>

      <section className="rounded-[28px] bg-[#23291f] px-6 py-7 shadow-[0_18px_40px_-24px_rgba(35,41,31,0.7)]">
        <p className="text-[11px] font-medium uppercase tracking-[0.22em] text-[#9aa581]">{vac.label} · day {b?.dayIndex} of {b?.tripDays}</p>
        <h1 className="font-display mt-3 text-[26px] font-semibold leading-[1.16] text-[#f4f1e8]">Enjoy it. You earned this.</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-[#cfccba]">Protein first, one indulgence per meal, water between drinks. The strict targets are paused and your streak is safe — stay inside your budget and this trip can't cost you a thing.</p>
      </section>

      {b?.budget != null ? (
        <section className="mt-4 rounded-3xl border border-[#cdd4bb] bg-[#eef0e6] p-5">
          <div className="flex items-baseline justify-between">
            <h2 className="font-display text-[18px] font-semibold text-[#23291f]">Trip budget</h2>
            <span className="text-[12px] text-[#6b7355]">{b.daysLeft} day{b.daysLeft === 1 ? '' : 's'} left</span>
          </div>
          <p className="mt-2 font-display text-[28px] font-semibold text-[#23291f]">{Math.max(0, b.remaining).toLocaleString()}<span className="text-[15px] font-normal text-[#6b7355]"> cal left of {b.budget.toLocaleString()}</span></p>
          <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-[#dbe0cd]">
            <div className={`h-full rounded-full transition-all ${b.remaining < 0 ? 'bg-[#b0552a]' : 'bg-[#3d4a32]'}`} style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-3 text-[13px] leading-snug text-[#4a5238]">
            {b.remaining >= 0
              ? `You banked ${b.banked.toLocaleString()} cal from this week's deficit. Stay inside this and the week nets even — you don't lose an ounce of progress.`
              : `You're ${(-b.remaining).toLocaleString()} past the buffer — from here it's a small real gain. Ease off, hydrate, and we reset clean when you're home.`}
          </p>
          {b.bigDay && <p className="mt-2 rounded-xl bg-[#f7ecd6] px-3 py-2 text-[12px] leading-snug text-[#8a5a1e]">Big day — you can't productively spend a whole weekend's buffer in one night. Slow down and drink water.</p>}
        </section>
      ) : (
        <section className="mt-4 rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] p-4 text-[13px] leading-relaxed text-[#6b6857]">Log a weigh-in to unlock a calorie budget. For now: protein at each meal, one indulgence at a time, and plenty of water.</section>
      )}

      <section className="mt-4 grid grid-cols-2 gap-2">
        <button onClick={hairDone ? undefined : onKeystone}
          className={`rounded-2xl border px-3.5 py-3 text-left transition ${hairDone ? 'border-[#cdd6b8] bg-[#eef0e6]' : 'border-[#d8d1c2] bg-[#fbf9f3] active:scale-[0.99]'}`}>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#7d8a5f]">Keystone</p>
          <p className="mt-0.5 flex items-center gap-1.5 text-[14px] font-medium text-[#23211c]">
            {hairDone && <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#3d4a32" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>}
            {hairDone ? 'Minoxidil done' : 'Minoxidil tonight'}
          </p>
          <p className="mt-0.5 text-[11px] leading-snug text-[#8a8474]">{hairDone ? 'The one you never skip.' : 'Tap when applied — hair only works daily.'}</p>
        </button>
        <div className="rounded-2xl border border-[#d8d1c2] bg-[#fbf9f3] px-3.5 py-3">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#7d8a5f]">Hydrate</p>
          <p className="mt-0.5 text-[14px] font-medium text-[#23211c]">{water} / {wTarget} glasses</p>
          <div className="mt-1.5 flex gap-1.5">
            <button onClick={() => onWater(-1)} className="grid h-7 w-7 place-items-center rounded-full bg-[#e3ddcd] text-[16px] text-[#3d4a32] active:scale-90">−</button>
            <button onClick={() => onWater(1)} className="grid h-7 w-7 place-items-center rounded-full bg-[#3d4a32] text-[16px] text-[#f4f1e8] active:scale-90">+</button>
          </div>
        </div>
      </section>

      <section className="mt-4 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-5">
        <h2 className="font-display text-[18px] font-semibold text-[#23211c]">Log what you ate</h2>
        <p className="mb-3 mt-0.5 text-[12px] text-[#8a8474]">Tap a NYC pick or search. Calories are padded a little on purpose — restaurants under-count.</p>
        <DietCard state={state} dateIso={today} day={day} budget={b}
          onLog={onLogFood} onRemove={onRemoveFood} onAdd={onAddFood} onSaveCustom={onSaveCustom} onImport={onImportFood} onLoc={onSetLoc} onReset={onResetFood} onMove={onMoveFood} onToggleDone={onToggleDietDone} />
      </section>

      <div className="mt-4 flex items-center gap-2 rounded-2xl bg-[#eef0e6] px-4 py-3 text-[13px] leading-snug text-[#3d4a32]">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" /></svg>
        <span>{streak > 0 ? `Your ${streak}-day streak is frozen and safe` : 'Streak paused — vacation days are auto-forgiven'} — it resumes the day you're home.</span>
      </div>

      <p className="mt-6 text-center text-[12px] text-[#a39c8d]">Vacation ends {fmtMD(vac.end)}. Consistency over intensity — even on the road.</p>
    </div>
  )
}

// The night-before nudge on the normal dashboard (informational).
function PreTripBanner({ vac }) {
  return (
    <div className="mb-4 flex w-full items-center gap-2 rounded-xl border border-[#cdd4bb] bg-[#eef0e6] px-3 py-2.5 text-[12px] leading-snug text-[#3d4a32]">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d="M17.8 19.2 16 11l3.5-3.5A2.12 2.12 0 0 0 16.5 4.5L13 8 4.8 6.2a1 1 0 0 0-.9 1.7l6.1 4-1.6 3.4-2.4-.5a1 1 0 0 0-.9 1.6l4 4a1 1 0 0 0 1.6-.9l-.5-2.4 3.4-1.6 4 6.1a1 1 0 0 0 1.7-.9Z" /></svg>
      <span><span className="font-semibold">{vac.label} starts tomorrow.</span> Pack minoxidil + travel skincare, plan to walk. Vacation mode switches on automatically.</span>
    </div>
  )
}

// Welcome-back card during the return window: reassurance + scale amnesty.
function ReturnCard({ state, ret }) {
  return (
    <section className="mt-4 rounded-3xl border border-[#cdd4bb] bg-[#eef0e6] p-5">
      <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#7d8a5f]">Welcome back</p>
      <h2 className="mt-1 font-display text-[18px] font-semibold text-[#23291f]">Ease back in — don't panic at the scale.</h2>
      <p className="mt-1.5 text-[13px] leading-relaxed text-[#4a5238]">{reassurance(state, ret.vac)}</p>
      <p className="mt-2 text-[12px] text-[#6b7355]">Weigh-ins unlock in {ret.weighUnlockIn} day{ret.weighUnlockIn === 1 ? '' : 's'}. Today: a long walk, protein, water — and resume your routines.</p>
    </section>
  )
}

// Steps are a single yes/no: did you hit your 10k? The exact count isn't
// tracked — anything past target is just bonus. One tap marks it done.
function StepsToggle({ done, target, onDone }) {
  const label = (target || 10000).toLocaleString()
  if (done) {
    return (
      <div className="flex items-center justify-between rounded-2xl border border-[#cdd6b8] bg-[#eef0e6] px-4 py-3">
        <span className="flex items-center gap-2.5">
          <span className="grid h-6 w-6 place-items-center rounded-full bg-[#3d4a32]">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#f4f1e8" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
          </span>
          <span className="text-[14px] font-medium text-[#23291f]">{label} steps — done</span>
        </span>
        <button onClick={() => onDone(false)} className="text-[12px] font-medium text-[#7d8a5f] active:opacity-70">Undo</button>
      </div>
    )
  }
  return (
    <button onClick={() => onDone(true)}
      className="flex w-full items-center justify-between rounded-2xl border border-[#d8d1c2] bg-[#fbf9f3] px-4 py-3 active:scale-[0.99]">
      <span className="flex items-center gap-2.5">
        <span className="h-6 w-6 rounded-full border-2 border-[#cfc7b5]" />
        <span className="text-[14px] font-medium text-[#4a463c]">Hit your {label} steps?</span>
      </span>
      <span className="text-[12px] font-semibold text-[#3d4a32]">Mark done</span>
    </button>
  )
}

function FocusCard({ focus, day, profile, hour, weightLog, state, dateIso, onStepsDone, onStartTrain, train, onSwapDay, onSkipMove, onUndoSkipMove, onReflect, onStartHair, onCardio, onLogFood, onRemoveFood, onAddFood, onSaveCustom, onImportFood, onSetLoc, onResetFood, onMoveFood, onToggleDietDone, onWater, onWeight }) {
  const r = day.routines, w = day.workout, meals = day.meals || {}
  return (
    <section className="rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-5 shadow-[0_2px_10px_-6px_rgba(60,55,40,0.25)]">
      <h2 className="font-display mb-3 text-xl font-semibold text-[#23211c]">{FOCUS_TITLE[focus]}</h2>

      {/* Skin/hair are not focus targets — tapping their Today rows opens the guided
          flow directly. Skin's product + sensitivity controls live in the Manage
          products modal (reachable from the skin journey). */}

      {focus === 'hair' && (
        <div className="space-y-2">
          <SkinStart label="Start morning hair" done={r.haircareAM} primary={hour < 17} locked={!(hour >= 6 && hour < 12)} hint="Opens 6 AM" onClick={() => onStartHair('am')} />
          <SkinStart label="Start evening hair" done={r.haircarePM} primary={hour >= 17} locked={hour < 18} hint="Opens 6 PM" onClick={() => onStartHair('pm')} />
        </div>
      )}

      {focus === 'water' && (
        <div>
          <div className="flex items-center justify-center gap-6">
            <RoundBtn onClick={() => onWater(-1)}>−</RoundBtn>
            <div className="text-center">
              <div className="font-display text-4xl font-semibold text-[#23211c]">{day.water || 0}</div>
              <div className="text-xs text-[#8a8474]">of {profile.waterTarget} glasses</div>
            </div>
            <RoundBtn onClick={() => onWater(1)}>+</RoundBtn>
          </div>
          <div className="mt-4 flex justify-center gap-1.5">
            {Array.from({ length: profile.waterTarget }).map((_, i) => (
              <span key={i} className={`h-2.5 w-2.5 rounded-full ${i < (day.water || 0) ? 'bg-[#3d4a32]' : 'bg-[#e0d9c9]'}`} />
            ))}
          </div>
        </div>
      )}

      {focus === 'weight' && (
        <div className="space-y-4">
          <WeightCard embedded weightLog={weightLog} today={dateIso} day={day} onSave={onWeight} />
          <WeightTimeline state={state} today={dateIso} />
        </div>
      )}

      {focus === 'diet' && (
        <DietCard state={state} dateIso={dateIso} day={day}
          onLog={onLogFood} onRemove={onRemoveFood} onAdd={onAddFood} onSaveCustom={onSaveCustom} onImport={onImportFood} onLoc={onSetLoc} onReset={onResetFood} onMove={onMoveFood} onToggleDone={onToggleDietDone} />
      )}

      {focus === 'movement' && (
        <div className="space-y-3">
          <MoveMakeupCard acc={movementAccount(state, dateIso)} />
          {/* Lift skipped today → hide the session + strategy entirely and show
              only the skipped state (with undo) below. Either/or, never both. */}
          {!(day.workout?.skip && !train?.rest) && (
            <>
              <TrainStrategy state={state} dateIso={dateIso} />
              <TrainStart train={train} onStart={onStartTrain} />
            </>
          )}
          {onSwapDay && train?.swaps?.length > 0 && !train.active && !train.done && !day.workout?.skip && (
            <div>
              <p className="text-[12px] text-[#8a8474]">Less time? Swap today's {train.label} day:</p>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {train.swaps.map((o) => (
                  <button key={o.dayType} onClick={() => onSwapDay(o.dayType)}
                    className="rounded-full border border-[#d8d1c2] bg-[#fbf9f3] px-3 py-1.5 text-[13px] font-medium text-[#4a463c] active:scale-95">
                    {o.label} · ~{o.estMin} min
                  </button>
                ))}
              </div>
            </div>
          )}
          {onSkipMove && !train?.rest && (!train?.active && !train?.done || day.workout?.skip) && (
            <MoveSkip kind="gym" skip={day.workout?.skip} planned={train?.label} onSkip={onSkipMove} onUndo={onUndoSkipMove} onReflect={onReflect} />
          )}
          {(() => {
            const cMin = Number(day.cardio?.minutes) || 0
            const cDone = !!(day.cardio?.done || cMin > 0)
            const cWk = cardioMinutesInWindow(state.days || {}, dateIso, 7)
            const cTgt = rampTargetMin(state, dateIso)
            return cDone ? (
              <div className="flex items-center justify-between rounded-2xl border border-[#cdd6b8] bg-[#eef0e6] px-4 py-3">
                <span className="flex items-center gap-2.5">
                  <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#3d4a32]"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#f4f1e8" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg></span>
                  <span className="text-[14px] font-medium text-[#23291f]">Cardio {cMin} min done · {cWk}/{cTgt} min this week</span>
                </span>
                {onCardio && <button onClick={onCardio} className="shrink-0 text-[12px] font-medium text-[#7d8a5f] active:opacity-70">Edit</button>}
              </div>
            ) : (
              <button onClick={onCardio} className="flex w-full items-center justify-between rounded-2xl border border-[#d8d1c2] bg-[#fbf9f3] px-4 py-3 active:scale-[0.99]">
                <span className="flex items-center gap-2.5">
                  <span className="h-6 w-6 shrink-0 rounded-full border-2 border-[#cfc7b5]" />
                  <span className="text-[14px] font-medium text-[#3a362c]">Zone 2 cardio</span>
                </span>
                <span className="text-[12px] text-[#8a8474]">{cWk}/{cTgt} min this week</span>
              </button>
            )
          })()}
          <TrainingProgress state={state} />
        </div>
      )}
    </section>
  )
}

// Weekly check-in: outcome-driven findings + one-tap plan adjustments.
function CheckinCard({ checkin, onApply, onDismiss }) {
  const hasChanges = Object.keys(checkin.changes).length > 0
  return (
    <section className="mt-4 rounded-2xl border border-[#cdd6b8] bg-[#eef0e6] px-4 py-3.5">
      <p className="text-[11px] uppercase tracking-[0.18em] text-[#7d8a5f]">Weekly check-in</p>
      <ul className="mt-2 space-y-1.5">
        {checkin.findings.map((f, i) => (
          <li key={i} className="flex gap-2 text-[13px] leading-snug text-[#3a4230]">
            <span className={`mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full ${f.tone === 'warn' ? 'bg-[#c9742e]' : 'bg-[#5b6a44]'}`} />
            <span><span className="font-semibold">{f.area}.</span> {f.text}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        {hasChanges && <button onClick={() => onApply(checkin.changes)} className="rounded-full bg-[#3d4a32] px-4 py-1.5 text-[13px] font-semibold text-[#f4f1e8]">Apply changes</button>}
        <button onClick={onDismiss} className="rounded-full px-3 py-1.5 text-[13px] font-medium text-[#6f6a5d]">{hasChanges ? 'Not now' : 'Got it'}</button>
      </div>
    </section>
  )
}

// A compact "you're getting stronger" recap: recent sessions with sets, volume, PRs.
function TrainingProgress({ state }) {
  const sessions = recentSessions(state, 4)
  if (!sessions.length) return null
  return (
    <div className="rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] p-3">
      <p className="mb-2 text-[11px] uppercase tracking-[0.18em] text-[#a39c8d]">Recent sessions</p>
      <div className="space-y-1.5">
        {sessions.map((s) => (
          <div key={s.date} className="flex items-center justify-between text-[13px]">
            <span className="text-[#3a382f]">{s.label} <span className="text-[#a39c8d]">· {fmtMD(s.date)}</span></span>
            <span className="text-[12px] text-[#8a8474]">{s.sets} sets · {s.volume.toLocaleString()} lb{s.beaten > 0 ? ` · ${s.beaten} PR` : ''}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

// The trainer's call as a single CTA: start / resume / done / rest. The brains
// already picked the day — this just opens the guided session.
// The macrocycle banner: where you are in the journey to the body-fat deadline
// and this week's strategic intent, with a 4-week block progress bar.
function TrainStrategy({ state, dateIso }) {
  const ph = trainingPhase(state, dateIso)
  const tone = ph.deload
    ? { border: 'border-[#dcc49a]', bg: 'bg-[#f7efe0]', dot: 'bg-[#c9742e]', tag: 'bg-[#e7d3b2] text-[#8a5a1e]' }
    : ph.heavy
      ? { border: 'border-[#9fae82]', bg: 'bg-[#eef0e6]', dot: 'bg-[#3d4a32]', tag: 'bg-[#3d4a32] text-[#f4f1e8]' }
      : { border: 'border-[#e6dfd0]', bg: 'bg-[#fbf9f3]', dot: 'bg-[#3d4a32]', tag: 'bg-[#e3e7d6] text-[#4a553a]' }
  return (
    <div className={`rounded-2xl border ${tone.border} ${tone.bg} px-4 py-3`}>
      <div className="flex items-baseline justify-between">
        <p className="text-[11px] uppercase tracking-[0.18em] text-[#7d8a5f]">Strategy</p>
        <p className="text-[11px] text-[#a39c8d]">
          {ph.totalWeeks ? `Week ${ph.weekNumber} of ${ph.totalWeeks}` : `Week ${ph.weekNumber}`}
          {ph.daysLeft != null ? ` · ${ph.daysLeft}d to goal` : ''}
        </p>
      </div>
      <div className="mt-1 flex items-center gap-2">
        <p className="font-display text-[17px] font-semibold text-[#23211c]">
          Block {ph.blockNumber}{ph.totalBlocks ? ` of ${ph.totalBlocks}` : ''} · {ph.label}
        </p>
        <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${tone.tag}`}>{ph.short}</span>
      </div>
      <p className="mt-1 text-[13px] leading-snug text-[#5b574c]">{ph.line}</p>
      <div className="mt-2.5 flex gap-1" aria-label={`Week ${ph.weekInBlock} of ${ph.blockLen} in this block`}>
        {Array.from({ length: ph.blockLen }).map((_, i) => (
          <span key={i} className={`h-1.5 flex-1 rounded-full ${
            i + 1 < ph.weekInBlock ? 'bg-[#9aa581]' : i + 1 === ph.weekInBlock ? tone.dot : 'bg-[#e0d9c9]'}`} />
        ))}
      </div>
    </div>
  )
}

function TrainStart({ train, onStart }) {
  const { active, done, rest, label, estMin } = train || {}
  const title = active ? 'Resume session' : done ? `${label} — logged` : rest ? 'Rest recommended' : `${label} day`
  const sub = active ? "You're mid-session — pick up where you left off"
    : done ? "Today's training is in the books"
    : rest ? 'You can open it to train anyway'
    : `Guided session · about ${estMin} min. The plan's ready.`
  return (
    <button onClick={onStart}
      className={`flex w-full items-center justify-between rounded-2xl px-4 py-3 text-left transition active:scale-[0.99] ${
        done ? 'border border-[#e0d9c9] bg-[#f3efe6] text-[#4a463c]'
        : rest ? 'border border-[#e0d9c9] bg-[#f3efe6] text-[#4a463c] hover:bg-[#ebe6da]'
        : `bg-[#3d4a32] text-[#f4f1e8] ${active ? 'pulse-attention' : ''}`
      }`}>
      <span>
        <span className="block text-[15px] font-semibold">{title}</span>
        <span className={`mt-0.5 block text-[12px] ${done || rest ? 'text-[#8a8474]' : 'text-[#cfd6bd]'}`}>{sub}</span>
      </span>
      {done
        ? <span className="text-[12px] font-medium text-[#5b6745]">Done</span>
        : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>}
    </button>
  )
}

// Protein-first pantry card: ring + location toggle + next-grab recommendation +
// tap-to-log pantry + running log. Calorie line appears once weight is known.
// The day-plan wizard: a couple of quick questions to enrich the prompt, then the
// copy → paste round-trip. The reply doesn't just make a checklist — it can swap
// today's session type and set how I get my movement in.
const DP_QUESTIONS = [
  { key: 'wokeAt', q: 'When did you wake up today?', opts: ['Before 6am', '6–8am', '8–10am', 'After 10am'] },
  { key: 'sleptAt', q: 'When did you go to bed last night?', opts: ['Before 10pm', '10–11pm', '11pm–12', 'After 12am'] },
  { key: 'feel', q: 'How do you feel right now?', opts: ['Fresh', 'Fine', 'Tired', 'Sore', 'Stressed'] },
  { key: 'trainingCapacity', q: 'Time / energy for training today?', opts: ['Full session', 'Short session', 'Just a walk', 'Nothing today'] },
]
function DayPlanModal({ state, today, onSave, onClose }) {
  const [phase, setPhase] = useState('inputs') // 'inputs' → 'exchange'
  const [answers, setAnswers] = useState({})
  const [foodOptions, setFoodOptions] = useState('')
  const [priorities, setPriorities] = useState('')
  const [copied, setCopied] = useState(false)
  const [paste, setPaste] = useState('')
  const inputs = useMemo(() => ({ ...answers, foodOptions: foodOptions.trim() || undefined, priorities: priorities.trim() || undefined }), [answers, foodOptions, priorities])
  // Quick food-option chips, tuned to where I am today so they pre-fill the common
  // scenarios (office pizza / Sweetgreen vs. what's in the fridge at home).
  const foodLoc = (state.days?.[today]?.foodLoc) || defaultLocation(today)
  const FOOD_CHIPS = foodLoc === 'office'
    ? ['Office pizza today', 'Sweetgreen run', 'Just the office Oikos', 'Office grilled chicken', 'Eating lunch out']
    : ['Just what\'s in the fridge', 'Homemade chicken bowl', 'Greek yogurt + fruit', 'Ordering out tonight', 'Cooking chicken']
  const addFoodChip = (txt) => setFoodOptions((cur) => {
    const parts = cur.split(',').map((s) => s.trim()).filter(Boolean)
    if (parts.some((p) => p.toLowerCase() === txt.toLowerCase())) return cur
    return parts.length ? `${cur.replace(/[,\s]*$/, '')}, ${txt}` : txt
  })
  const prompt = useMemo(() => buildDayPlanPrompt(state, today, new Date(), inputs), [state, today, inputs])
  const parsed = useMemo(() => (paste.trim() ? parseDayPlan(paste) : null), [paste])
  useEffect(() => {
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])
  const copyPrompt = async () => {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(prompt)
      else { const ta = document.createElement('textarea'); ta.value = prompt; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove() }
      setCopied(true); setTimeout(() => setCopied(false), 1600)
    } catch { /* ignore */ }
  }
  const whenLabel = { now: 'Now', soon: 'Soon', evening: 'Evening', 'before-bed': 'Before bed' }
  const dtLabel = { push: 'Push', pull: 'Pull', legs: 'Legs', rest: 'Rest' }
  return createPortal(
    <div className="fixed inset-0 z-[60] flex flex-col overflow-hidden overscroll-none bg-[#f1ede4] sk-takeover-in">
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col overflow-y-auto px-5 pt-6 pb-8">
        <button onClick={() => (phase === 'exchange' ? setPhase('inputs') : onClose())} className="mb-4 inline-flex items-center gap-1 text-sm font-medium text-[#6f6a5d]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>{phase === 'exchange' ? 'Edit answers' : 'Back'}
        </button>
        <h1 className="font-display text-[24px] font-semibold text-[#23211c]">Plan the rest of my day</h1>

        {phase === 'inputs' ? (
          <>
            <p className="mt-1 text-[13px] leading-snug text-[#8a8474]">A few quick taps so the AI's plan fits how today actually feels. All optional.</p>
            <div className="mt-4 flex flex-col gap-4">
              {DP_QUESTIONS.map((qq) => (
                <div key={qq.key}>
                  <p className="text-[13px] font-medium text-[#23211c]">{qq.q}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {qq.opts.map((o) => (
                      <button key={o} onClick={() => setAnswers((a) => ({ ...a, [qq.key]: a[qq.key] === o ? undefined : o }))}
                        className={`rounded-full border px-3 py-1.5 text-[12px] font-medium active:scale-95 ${answers[qq.key] === o ? 'border-[#3d4a32] bg-[#3d4a32] text-[#f4f1e8]' : 'border-[#d8d1c2] bg-white text-[#4a463c]'}`}>{o}</button>
                    ))}
                  </div>
                </div>
              ))}
              <div>
                <p className="text-[13px] font-medium text-[#23211c]">What are your food options today?</p>
                <p className="mt-0.5 text-[11px] leading-snug text-[#a39c8d]">Tap what fits, or type your own — so the AI works with what you've actually got, on top of your usual pantry.</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {FOOD_CHIPS.map((c) => (
                    <button key={c} onClick={() => addFoodChip(c)}
                      className="rounded-full border border-[#d8d1c2] bg-white px-2.5 py-1 text-[12px] font-medium text-[#4a463c] active:scale-95">+ {c}</button>
                  ))}
                </div>
                <textarea value={foodOptions} onChange={(e) => setFoodOptions(e.target.value)} rows={2} placeholder="e.g. Oikos in the fridge, pizza at the office today, or I could hit Sweetgreen…"
                  className="mt-2 w-full resize-y rounded-xl border border-[#ddd5c5] bg-white px-3 py-2 text-[13px] text-[#23211c] outline-none focus:border-[#3d4a32]" />
              </div>
              <div>
                <p className="text-[13px] font-medium text-[#23211c]">Anything else on your plate today?</p>
                <input value={priorities} onChange={(e) => setPriorities(e.target.value)} placeholder="e.g. big meeting at 4, dinner out tonight…"
                  className="mt-2 w-full rounded-xl border border-[#ddd5c5] bg-white px-3 py-2 text-[13px] text-[#23211c] outline-none focus:border-[#3d4a32]" />
              </div>
            </div>
            <button onClick={() => setPhase('exchange')} className="mt-6 w-full rounded-full bg-[#3d4a32] px-4 py-3 text-[14px] font-semibold text-[#f4f1e8] active:scale-[0.99]">Build my prompt →</button>
          </>
        ) : (
          <>
            <p className="mt-1 text-[13px] leading-snug text-[#8a8474]">The prompt now carries your answers plus your whole day. The AI plans the rest of today — and can swap your session or movement to match. Paste its reply back to drive your day.</p>

            <div className="mt-4 rounded-2xl border border-[#cdd4bb] bg-[#eef0e6] px-4 py-3">
              <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#6b7355]">Step 1 · the prompt</p>
              <button onClick={copyPrompt} className="mt-2 w-full rounded-full bg-[#3d4a32] px-4 py-2.5 text-[13px] font-semibold text-[#f4f1e8] active:scale-[0.99]">{copied ? 'Copied!' : 'Copy the prompt'}</button>
            </div>

            <div className="mt-5 flex items-center justify-between">
              <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#a39c8d]">Step 2 · paste the AI's reply</p>
              {paste && <button onClick={() => setPaste('')} className="text-[12px] font-medium text-[#8a5a1e] active:opacity-70">Clear</button>}
            </div>
            <textarea value={paste} onChange={(e) => setPaste(e.target.value)} rows={5} placeholder='Paste the reply — it ends with {"trainingDayType":…,"plan":[ … ]}'
              className="mt-2 w-full resize-y rounded-2xl border border-[#ddd5c5] bg-white px-3.5 py-3 text-[13px] text-[#23211c] outline-none focus:border-[#3d4a32]" />
            {parsed && !parsed.ok && <p className="mt-2 text-[12px] text-[#8a2e2e]">{parsed.error}</p>}

            {parsed?.ok && (
              <div className="mt-3 rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] p-4">
                {parsed.focus && <p className="text-[13px] leading-snug text-[#33322c]"><span className="font-semibold text-[#3d4a32]">Focus · </span>{parsed.focus}</p>}
                {(parsed.trainingDayType || parsed.movement) && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {parsed.trainingDayType && <span className="rounded-full bg-[#dfe6cf] px-2.5 py-0.5 text-[11px] font-semibold text-[#3d4a32]">Session → {dtLabel[parsed.trainingDayType]}</span>}
                    {parsed.movement && <span className="rounded-full bg-[#eef0e6] px-2.5 py-0.5 text-[11px] font-medium text-[#3d4a32]">Move: {parsed.movement}</span>}
                  </div>
                )}
                <ol className="mt-2.5 flex flex-col gap-2">
                  {parsed.items.map((it, i) => (
                    <li key={i} className="flex gap-2.5">
                      <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[#3d4a32] text-[10px] font-semibold text-[#f4f1e8]">{i + 1}</span>
                      <span className="min-w-0">
                        <span className="text-[13px] font-medium text-[#23211c]">{it.action}{(it.at || it.when) && <span className="ml-1.5 rounded-full bg-[#eef0e6] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[#6b7355]">{it.at || whenLabel[it.when]}{it.at && it.durationMin ? ` · ${it.durationMin}m` : ''}</span>}</span>
                        {it.why && <span className="mt-0.5 block text-[12px] leading-snug text-[#8a8474]">{it.why}</span>}
                      </span>
                    </li>
                  ))}
                </ol>
                <button onClick={() => onSave(parsed)} className="mt-3 w-full rounded-full bg-[#3d4a32] px-4 py-3 text-[14px] font-semibold text-[#f4f1e8] active:scale-[0.99]">Save & drive my day</button>
              </div>
            )}
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}

// The saved plan as a dashboard checklist — tick items off; re-plan or clear.
function DayPlanCard({ plan, onToggle, onReplan, onClear, onTailor }) {
  const items = plan.items || []
  const done = items.filter((i) => i.done).length
  const whenLabel = { now: 'Now', soon: 'Soon', evening: 'Evening', 'before-bed': 'Before bed' }
  return (
    <section className="mt-2 rounded-2xl border border-[#e7d4b6] bg-[#f7ecd6] p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[#8a5a1e]">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#f7ecd6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l1.6 4L18 8l-4 1.4L12 13l-1.6-3.6L6 8l4.4-1z" /></svg>
          </span>
          <h2 className="font-display text-[16px] font-semibold text-[#5c3d13]">Your plan for the rest of today</h2>
        </div>
        <span className="text-[12px] font-medium text-[#8a5a1e]">{done}/{items.length}</span>
      </div>
      {plan.focus && <p className="mt-2 text-[12px] leading-snug text-[#8a5a1e]">{plan.focus}</p>}
      {onTailor && (
        <button onClick={onTailor} className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-full bg-[#3d4a32] px-4 py-2 text-[12px] font-semibold text-[#f4f1e8] active:scale-[0.99]">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l1.6 4L18 8l-4 1.4L12 13l-1.6-3.6L6 8l4.4-1z" /></svg>
          Tailor your {({ push: 'Push', pull: 'Pull', legs: 'Legs' }[plan.trainingDayType])} session with AI →
        </button>
      )}
      {(plan.trainingDayType || plan.movement) && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {plan.trainingDayType && <span className="rounded-full bg-[#efe0c4] px-2.5 py-0.5 text-[11px] font-semibold text-[#5c3d13]">Session → {({ push: 'Push', pull: 'Pull', legs: 'Legs', rest: 'Rest' }[plan.trainingDayType])}</span>}
          {plan.movement && <span className="rounded-full bg-[#efe0c4] px-2.5 py-0.5 text-[11px] font-medium text-[#5c3d13]">Move: {plan.movement}</span>}
        </div>
      )}
      <ul className="mt-3 flex flex-col gap-1.5">
        {items.map((it) => (
          <li key={it.id}>
            <button onClick={() => onToggle(it.id)} className="flex w-full items-start gap-2.5 text-left active:opacity-80">
              <span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border ${it.done ? 'border-[#8a5a1e] bg-[#8a5a1e]' : 'border-[#c9a978] bg-[#fbf3e3]'}`}>
                {it.done && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#f7ecd6" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>}
              </span>
              <span className="min-w-0">
                <span className={`text-[13px] font-medium ${it.done ? 'text-[#b09a7a] line-through' : 'text-[#5c3d13]'}`}>{it.action}{(it.at || it.when) && !it.done && <span className="ml-1.5 rounded-full bg-[#f0dcc0] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[#8a5a1e]">{it.at || whenLabel[it.when]}{it.at && it.durationMin ? ` · ${it.durationMin}m` : ''}</span>}</span>
                {it.why && !it.done && <span className="mt-0.5 block text-[12px] leading-snug text-[#a07a3e]">{it.why}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex items-center gap-4 border-t border-[#e7d4b6] pt-2.5">
        <button onClick={onReplan} className="text-[12px] font-semibold text-[#8a5a1e] active:opacity-70">Re-plan</button>
        <button onClick={onClear} className="text-[12px] font-medium text-[#b3946a] active:opacity-70">Clear</button>
      </div>
    </section>
  )
}

// Log a day of eating by describing it to an LLM (with photos), then pasting its
// JSON reply back. The prompt carries your pantry + partial diary so the macros
// are accurate and nothing double-counts; the reply is parsed to a preview you
// confirm before it hits the log.
function AiFoodModal({ state, today, onImport, onClose }) {
  const prompt = useMemo(() => buildFoodLogPrompt(state, today), [state, today])
  const [copied, setCopied] = useState(false)
  const [paste, setPaste] = useState('')
  const parsed = useMemo(() => (paste.trim() ? parseFoodImport(paste) : null), [paste])
  useEffect(() => {
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])
  const copyPrompt = async () => {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(prompt)
      else { const ta = document.createElement('textarea'); ta.value = prompt; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove() }
      setCopied(true); setTimeout(() => setCopied(false), 1600)
    } catch { /* ignore */ }
  }
  const totals = parsed?.ok ? parsed.items.reduce((a, it) => ({ p: a.p + it.protein, k: a.k + it.kcal }), { p: 0, k: 0 }) : null
  const add = () => { if (parsed?.ok) { onImport(parsed.items); onClose() } }
  return createPortal(
    <div className="fixed inset-0 z-[60] flex flex-col overflow-hidden overscroll-none bg-[#f1ede4] sk-takeover-in">
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col overflow-y-auto px-5 pt-6 pb-8">
        <button onClick={onClose} className="mb-4 inline-flex items-center gap-1 text-sm font-medium text-[#6f6a5d]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>Back
        </button>
        <h1 className="font-display text-[24px] font-semibold text-[#23211c]">Log food with AI</h1>
        <p className="mt-1 text-[13px] leading-snug text-[#8a8474]">Copy the prompt, paste it into ChatGPT or Claude, then just describe what you ate — attach meal photos if you like. Paste its reply back here and I'll add it to today.</p>

        {/* Step 1 — the prompt */}
        <div className="mt-4 rounded-2xl border border-[#cdd4bb] bg-[#eef0e6] px-4 py-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#6b7355]">Step 1 · the prompt</p>
          <p className="mt-1 text-[12.5px] leading-snug text-[#33413a]">It already knows your pantry and what you've logged today, so the macros stay accurate and nothing gets counted twice.</p>
          <button onClick={copyPrompt} className="mt-2.5 w-full rounded-full bg-[#3d4a32] px-4 py-2.5 text-[13px] font-semibold text-[#f4f1e8] active:scale-[0.99]">{copied ? 'Copied!' : 'Copy the prompt'}</button>
        </div>

        {/* Step 2 — paste the reply */}
        <div className="mt-5 flex items-center justify-between">
          <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#a39c8d]">Step 2 · paste the AI's reply</p>
          {paste && <button onClick={() => setPaste('')} className="text-[12px] font-medium text-[#8a5a1e] active:opacity-70">Clear</button>}
        </div>
        <textarea value={paste} onChange={(e) => setPaste(e.target.value)} rows={5} placeholder='Paste the JSON the AI replies with — e.g. {"items":[ ... ]}'
          className="mt-2 w-full resize-y rounded-2xl border border-[#ddd5c5] bg-white px-3.5 py-3 text-[13px] text-[#23211c] outline-none focus:border-[#3d4a32]" />

        {parsed && !parsed.ok && <p className="mt-2 text-[12px] text-[#8a2e2e]">{parsed.error}</p>}

        {parsed?.ok && (
          <div className="mt-3 rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] p-4">
            <div className="flex items-baseline justify-between">
              <p className="text-[13px] font-semibold text-[#23211c]">{parsed.items.length} item{parsed.items.length > 1 ? 's' : ''} ready</p>
              <p className="text-[12px] text-[#6b6857]">+{Math.round(totals.p)}g protein · {Math.round(totals.k)} cal</p>
            </div>
            <ul className="mt-2 divide-y divide-[#ece6da]">
              {parsed.items.map((it, i) => (
                <li key={i} className="flex items-center justify-between gap-3 py-1.5">
                  <span className="min-w-0 text-[13px] text-[#33322c]"><span className="font-medium">{it.name}</span>{it.portion ? <span className="text-[#8a8474]"> · {it.portion}</span> : ''} <span className="text-[11px] uppercase tracking-wide text-[#a39c8d]">{it.meal}</span></span>
                  <span className="shrink-0 text-[12px] tabular-nums text-[#6b6857]">{Math.round(it.protein)}g · {Math.round(it.kcal)} cal</span>
                </li>
              ))}
            </ul>
            <button onClick={add} className="mt-3 w-full rounded-full bg-[#3d4a32] px-4 py-3 text-[14px] font-semibold text-[#f4f1e8] active:scale-[0.99]">Add {parsed.items.length} to today</button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

function DietCard({ state, dateIso, day, onLog, onRemove, onAdd, onSaveCustom, onImport, onLoc, onReset, onMove, onToggleDone, budget }) {
  const [adding, setAdding] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [autoScan, setAutoScan] = useState(false) // open the barcode scanner on form mount
  const [builder, setBuilder] = useState(null) // { initial, editId } → ComponentBuilder
  const [qtyItem, setQtyItem] = useState(null) // long-pressed item → quantity editor
  const [confirmReset, setConfirmReset] = useState(false)
  const [reviewing, setReviewing] = useState(false) // full-screen day review
  const [foodGroup, setFoodGroup] = useState(null)  // selected pantry category (browse)
  const [query, setQuery] = useState('')            // live search across ALL foods
  const [browsing, setBrowsing] = useState(false)   // expand the full location/category browse
  const [justLogged, setJustLogged] = useState(null) // { name } → inline confirm + undo
  const proteinTarget = state.profile?.proteinTarget || PROTEIN_TARGET_DEFAULT
  const loc = day.foodLoc || defaultLocation(dateIso)
  const totals = dayTotals(day)
  const ct = calorieTarget(state)
  const allItems = effectivePantry(state)
  const items = pantryFor(allItems, loc)
  const log = day.food || []
  const logOne = (it) => { onLog(it, 1); setJustLogged({ name: it.name }) }
  // Most-logged foods, recency-weighted over the last ~60 tracked days — the fast
  // path for the ~20 things you actually eat.
  const freq = {}
  const dks = Object.keys(state.days || {}).sort().slice(-60)
  dks.forEach((k, i) => { const w = 1 + i / Math.max(1, dks.length); for (const e of state.days[k].food || []) if (e.id) freq[e.id] = (freq[e.id] || 0) + w })
  const byFreq = (a, b) => (freq[b.id] || 0) - (freq[a.id] || 0) || a.name.localeCompare(b.name)
  const qn = query.trim().toLowerCase()
  const results = qn ? allItems.filter((it) => it.name.toLowerCase().includes(qn)).sort(byFreq).slice(0, 40) : null
  const recent = [...allItems].filter((it) => freq[it.id]).sort(byFreq).slice(0, 8)
  const travel = budget ? allItems.filter((it) => it.travel).sort(byFreq) : null // NYC quick-picks
  const pPct = Math.min(100, Math.round((totals.protein / proteinTarget) * 100))
  const zone = ct && totals.count ? calorieZone(totals.kcal, ct.ceiling) : null
  const zoneCls = { green: 'text-[#5b6745]', yellow: 'text-[#866a1c]', red: 'text-[#b0552a]' }
  // Group the log by auto-assigned meal (older entries may lack `meal` → derive).
  // Pantry grouped by category so we show one group at a time (not a long list).
  const groups = [...new Set(items.map(groupOf))].sort((a, b) => GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b))
  const tabs = ['All', ...groups]
  const activeGroup = (foodGroup === 'All' || groups.includes(foodGroup)) ? foodGroup : groups[0]
  const shownItems = activeGroup === 'All' ? items : items.filter((it) => groupOf(it) === activeGroup)

  return (
    <div className="space-y-4">
      {/* reset today's entries — top layer */}
      {log.length > 0 && (
        <div className="-mb-1 flex justify-end">
          {confirmReset ? (
            <span className="text-[12px] text-[#8a8474]">Clear today's food?{' '}
              <button onClick={() => { onReset(); setConfirmReset(false) }} className="font-semibold text-[#b0552a]">Reset</button>{' · '}
              <button onClick={() => setConfirmReset(false)} className="text-[#8a8474]">Cancel</button>
            </span>
          ) : (
            <button onClick={() => setConfirmReset(true)} className="text-[12px] text-[#b3ac9c] hover:text-[#8a5a1e]">Reset day</button>
          )}
        </div>
      )}

      {/* protein ring (bar) + calorie guardrail (trip budget in vacation mode) */}
      <div>
        <div className="flex items-baseline justify-between">
          <span className="font-display text-[26px] font-semibold text-[#23211c]">
            {Math.round(totals.protein)}<span className="text-[15px] font-normal text-[#8a8474]"> / {proteinTarget}g protein</span>
          </span>
          {budget && budget.remaining != null
            ? <span className={`text-[13px] font-medium ${budget.remaining >= 0 ? 'text-[#5b6745]' : 'text-[#b0552a]'}`}>{Math.abs(budget.remaining).toLocaleString()} {budget.remaining >= 0 ? 'left' : 'over'}</span>
            : ct
              ? <span className={`text-[13px] ${zone ? zoneCls[zone] : 'text-[#8a8474]'}`}>{totals.kcal} / {ct.ceiling} cal</span>
              : <span className="text-[12px] text-[#b08a3a]">log weight for a calorie target</span>}
        </div>
        <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#e6dfd0]">
          <div className="h-full rounded-full bg-[#3d4a32] transition-all" style={{ width: `${pPct}%` }} />
        </div>
        {!budget && zone === 'yellow' && <p className="mt-1 text-[12px] text-[#866a1c]">A touch over target — still a deficit. Just don't drift higher.</p>}
        {!budget && zone === 'red' && <p className="mt-1 text-[12px] text-[#b0552a]">Well over target — today's deficit is mostly gone. Rein it in.</p>}
        {totals.count > 0 && (
          <p className="mt-1.5 text-[12px] text-[#8a8474]">
            {Math.round(totals.carbs)}g carbs · {Math.round(totals.fat)}g fat ·{' '}
            <span className={totals.fiber >= FIBER_TARGET ? 'text-[#5b6745]' : ''}>{Math.round(totals.fiber)}g fiber</span> ·{' '}
            <span className={totals.sugar > SUGAR_LIMIT ? 'text-[#b0552a]' : ''}>{Math.round(totals.sugar)} / {SUGAR_LIMIT}g sugar</span>
          </p>
        )}
      </div>

      {/* search-first food logger: type to find any food, or tap a recent one */}
      <div className="space-y-2.5">
        <div className="relative">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#a39c8d" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search your foods…"
            className="w-full rounded-xl border border-[#ddd5c5] bg-white py-2.5 pl-9 pr-9 text-[14px] text-[#23211c] outline-none focus:border-[#3d4a32]" />
          {query && (
            <button onClick={() => setQuery('')} aria-label="Clear search" className="absolute right-2 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-full text-[#8a8474] hover:bg-[#f1ede4]">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
            </button>
          )}
        </div>

        {results ? (
          results.length > 0 ? (
            <div className="space-y-1.5">{results.map((it) => <FoodRow key={it.id} item={it} onLogOne={() => logOne(it)} onQty={() => setQtyItem(it)} />)}</div>
          ) : (
            <p className="text-[13px] text-[#8a8474]">No match for “{query.trim()}”. Add it with “+ Add food” below.</p>
          )
        ) : (
          <>
            {travel && travel.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] uppercase tracking-[0.16em] text-[#a39c8d]">On the trip</p>
                {travel.map((it) => <FoodRow key={it.id} item={it} onLogOne={() => logOne(it)} onQty={() => setQtyItem(it)} />)}
              </div>
            )}
            {recent.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] uppercase tracking-[0.16em] text-[#a39c8d]">Recent</p>
                {recent.map((it) => <FoodRow key={it.id} item={it} onLogOne={() => logOne(it)} onQty={() => setQtyItem(it)} />)}
              </div>
            )}
            <button onClick={() => setBrowsing((b) => !b)} className="flex items-center gap-1 text-[12px] font-medium text-[#3d4a32]">
              {browsing ? 'Hide all foods' : 'Browse all foods'}
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`transition-transform ${browsing ? 'rotate-90' : ''}`}><path d="m9 18 6-6-6-6" /></svg>
            </button>
            {browsing && (
              <div className="space-y-2.5 rounded-2xl border border-[#e6dfd0] bg-[#faf7f0] p-3">
                <div className="flex gap-2">
                  {LOCATIONS.map((l) => <Chip key={l} small on={loc === l} onClick={() => onLoc(l)}>{l[0].toUpperCase() + l.slice(1)}</Chip>)}
                </div>
                {items.length > 0 ? (
                  <>
                    <div className="flex flex-wrap gap-1.5">
                      {tabs.map((g) => <Chip key={g} small on={g === activeGroup} onClick={() => setFoodGroup(g)}>{g}</Chip>)}
                    </div>
                    <div className="space-y-1.5">
                      {shownItems.map((it) => <FoodRow key={it.id} item={it} onLogOne={() => logOne(it)} onQty={() => setQtyItem(it)} />)}
                    </div>
                  </>
                ) : (
                  <p className="text-[13px] text-[#8a8474]">Nothing here yet — add what you ate below.</p>
                )}
              </div>
            )}
          </>
        )}

        {justLogged && (
          <div className="flex items-center justify-between rounded-xl bg-[#eef0e6] px-3 py-2 text-[12px] text-[#3d4a32] fade-in">
            <span className="flex items-center gap-1.5">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
              Logged {justLogged.name}.
            </span>
            <button onClick={() => { onRemove(log.length - 1); setJustLogged(null) }} className="font-semibold text-[#7d8a5f] active:opacity-70">Undo</button>
          </div>
        )}

        <p className="text-[11px] text-[#b3ac9c]">Tap ＋ to log one · tap a food to set a quantity.</p>
      </div>

      {/* quick-add — add by hand, or scan a packaged item's barcode */}
      {adding
        ? <AddFoodForm defaultLoc={loc} autoScan={autoScan} onAdd={(f) => { onAdd(f); setAdding(false) }}
            onBuild={(seed) => { setAdding(false); setBuilder({ initial: { ...seed, components: [] }, editId: null }) }}
            onCancel={() => setAdding(false)} />
        : (
          <div className="flex flex-wrap items-center gap-4">
            <button onClick={() => { setAutoScan(false); setAdding(true) }} className="text-[13px] font-medium text-[#3d4a32]">+ Add food</button>
            <button onClick={() => { setAutoScan(true); setAdding(true) }} className="flex items-center gap-1.5 text-[13px] font-medium text-[#3d4a32]">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 5v14M7 5v14M11 5v14M15 5v14M19 5v14M22 5v14" /></svg>
              Scan barcode
            </button>
            {onImport && (
              <button onClick={() => setAiOpen(true)} className="flex items-center gap-1.5 text-[13px] font-medium text-[#3d4a32]">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l1.6 4L18 8l-4 1.4L12 13l-1.6-3.6L6 8l4.4-1zM18 14l.9 2 2.1.9-2.1.9L18 20l-.9-2.2-2.1-.9 2.1-.9z" /></svg>
                Log with AI
              </button>
            )}
          </div>
        )}
        {aiOpen && <AiFoodModal state={state} today={dateIso} onImport={onImport} onClose={() => setAiOpen(false)} />}

      {/* today's food → its own screen (keeps the dashboard light) */}
      {log.length > 0 && (
        <button onClick={() => setReviewing(true)}
          className="flex w-full items-center justify-between border-t border-[#e6dfd0] pt-3 text-left">
          <span className="text-[13px] text-[#6f6a5d]">Today · {Math.round(totals.protein)}g protein{ct ? `, ${totals.kcal} cal` : ''} · {log.length} item{log.length > 1 ? 's' : ''}</span>
          <span className="flex items-center gap-1 text-[13px] font-medium text-[#3d4a32]">See today's food
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
          </span>
        </button>
      )}

      {/* done-for-the-day: stops the food nudges + marks the diet tile complete */}
      {onToggleDone && (
        day.dietClosed ? (
          <div className="flex items-center justify-between rounded-2xl bg-[#eef0e6] px-4 py-2.5">
            <span className="flex items-center gap-2 text-[13px] font-medium text-[#3d4a32]">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
              Done eating for today
            </span>
            <button onClick={onToggleDone} className="text-[12px] font-medium text-[#8a8474]">Reopen</button>
          </div>
        ) : (
          <button onClick={onToggleDone} className="w-full rounded-2xl border border-[#d8d1c2] bg-[#fbf9f3] px-4 py-2.5 text-[13px] font-medium text-[#4a463c] active:scale-[0.99]">
            Mark done for the day
          </button>
        )
      )}

      {qtyItem && (
        <QtyEditor item={qtyItem}
          onLog={(loggedItem, q) => { onLog(loggedItem, q); setJustLogged({ name: loggedItem.name }); setQtyItem(null) }}
          onEdit={(it) => { setQtyItem(null); setBuilder({ initial: { name: it.name, loc: it.loc, group: groupOf(it), components: componentsFromItem(it) }, editId: it.id }) }}
          onDuplicate={(it) => { setQtyItem(null); setBuilder({ initial: { name: `${it.name} copy`, loc: it.loc, group: groupOf(it), components: componentsFromItem(it) }, editId: null }) }}
          onClose={() => setQtyItem(null)} />
      )}
      {builder && (
        <RecipeBuilder initial={builder.initial} editId={builder.editId} pantry={effectivePantry(state)}
          onSave={(payload) => { onSaveCustom(payload, builder.editId); setBuilder(null) }}
          onCancel={() => setBuilder(null)} />
      )}
      {reviewing && (
        <FoodReview state={state} dateIso={dateIso} day={day} proteinTarget={proteinTarget}
          onRemove={onRemove} onReset={onReset} onMove={onMove} onClose={() => setReviewing(false)} />
      )}
    </div>
  )
}

// A scannable food row: macros visible at a glance, a ＋ to log one instantly,
// and a tap on the food itself to set a quantity. Replaces the old chip + hidden
// long-press so nothing about quantity is a secret gesture.
function FoodRow({ item, onLogOne, onQty }) {
  const bad = isUnhealthy(item)
  const macros = [item.protein != null ? `${item.protein}g P` : null, item.kcal != null ? `${item.kcal} cal` : null].filter(Boolean).join(' · ')
  return (
    <div className={`flex items-center gap-2 rounded-xl border px-3 py-2 ${bad ? 'border-[#e7d4b6] bg-[#fbf4e8]' : 'border-[#e6dfd0] bg-[#fbf9f3]'}`}>
      <button onClick={onQty} className="min-w-0 flex-1 text-left active:opacity-70">
        <p className="truncate text-[14px] font-medium text-[#23211c]">
          {bad && <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-[#c9742e] align-middle" title="Treat" />}
          {item.name}
        </p>
        <p className="truncate text-[12px] text-[#8a8474]">{item.portion}{macros ? ` · ${macros}` : ''}</p>
      </button>
      <button onClick={onLogOne} aria-label={`Log one ${item.name}`}
        className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#3d4a32] text-[#f4f1e8] transition active:scale-90">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5v14M5 12h14" /></svg>
      </button>
    </div>
  )
}

// Quantity editor (bottom sheet): set how many servings of an item to log in one
// go, with a live macro preview. The serving label is the item's own unit.
function QtyEditor({ item, onLog, onEdit, onDuplicate, onClose }) {
  const [qty, setQty] = useState('1') // raw text so decimals like 0.75 can be typed
  const [mods, setMods] = useState(() => Object.fromEntries((item.mods || []).map((m) => [m.id, m.default])))
  const q = (() => { const n = Number(qty); return n > 0 ? Math.round(n * 100) / 100 : 1 })()
  const bump = (d) => setQty((v) => String(Math.max(0.25, Math.round(((Number(v) || 0) + d) * 100) / 100)))
  const adj = applyMods(item, mods)
  const setMod = (m, v) => setMods((s) => ({ ...s, [m.id]: Math.max(m.min ?? 0, Math.min(m.max ?? 99, v)) }))
  const log = () => {
    const changed = (item.mods || []).filter((m) => mods[m.id] !== m.default)
      .map((m) => `${m.label.replace(/\s*\(.*\)/, '')}: ${mods[m.id]}${m.unit ? ` ${m.unit}` : ''}`).join(', ')
    onLog({ ...item, ...adj, portion: changed ? `${item.portion} · ${changed}` : item.portion }, q)
  }
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 px-4 fade-in" onClick={onClose}>
      <div className="w-full max-w-sm rounded-3xl bg-[#fbf9f3] p-5 shadow-[0_24px_60px_-20px_rgba(35,41,31,0.6)]" onClick={(e) => e.stopPropagation()}>
        <p className="font-display text-[19px] font-semibold text-[#23211c]">{item.name}</p>
        <p className="text-[13px] text-[#8a8474]">{item.portion} · {adj.protein}g protein · {adj.kcal} cal each</p>

        {(item.mods || []).length > 0 && (
          <div className="mt-3 space-y-1.5 rounded-2xl border border-[#e6dfd0] bg-[#f6f2e9] p-3">
            {item.mods.map((m) => (
              <div key={m.id} className="flex items-center justify-between">
                <span className="text-[13px] text-[#4a463c]">{m.label}{m.unit ? <span className="text-[#a39c8d]"> · {m.unit}</span> : null}</span>
                <div className="flex items-center gap-2">
                  <button onClick={() => setMod(m, mods[m.id] - 1)} className="grid h-7 w-7 place-items-center rounded-full bg-[#e3ddcd] text-[#3d4a32]">−</button>
                  <span className="min-w-[1.5rem] text-center text-[15px] font-semibold tabular-nums text-[#23211c]">{mods[m.id]}</span>
                  <button onClick={() => setMod(m, mods[m.id] + 1)} className="grid h-7 w-7 place-items-center rounded-full bg-[#e3ddcd] text-[#3d4a32]">+</button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="mt-4 flex items-center justify-center gap-5">
          <RoundBtn onClick={() => bump(-1)}>−</RoundBtn>
          <div className="text-center">
            <input value={qty} onChange={(e) => setQty(e.target.value)} onBlur={() => setQty(String(q))} inputMode="decimal"
              className="w-24 rounded-xl border border-[#ddd5c5] bg-white px-2 py-2 text-center font-display text-[26px] font-semibold text-[#23211c] outline-none focus:border-[#3d4a32]" />
            <div className="mt-1 text-[11px] text-[#a39c8d]">× {item.portion}</div>
          </div>
          <RoundBtn onClick={() => bump(1)}>+</RoundBtn>
        </div>

        <div className="mt-3 flex justify-center gap-2">
          {[0.5, 1, 2, 3, 5].map((n) => <Chip key={n} small on={q === n} onClick={() => setQty(String(n))}>×{n}</Chip>)}
        </div>

        <p className="mt-4 text-center text-[14px] text-[#3d4a32]">
          {q} × {item.portion} → <span className="font-semibold">{Math.round(adj.protein * q * 10) / 10}g protein</span>, {Math.round(adj.kcal * q)} cal
        </p>

        <button onClick={log} className="mt-4 w-full rounded-full bg-[#3d4a32] px-6 py-3 text-[15px] font-semibold text-[#f4f1e8]">Log it</button>
        <div className="mt-2 flex items-center justify-between">
          <button onClick={onClose} className="py-2 text-[13px] text-[#8a8474]">Cancel</button>
          <div className="flex items-center gap-4">
            {onDuplicate && <button onClick={() => onDuplicate(item)} className="py-2 text-[13px] font-medium text-[#8a8474]">Duplicate</button>}
            {onEdit && <button onClick={() => onEdit(item)} className="py-2 text-[13px] font-medium text-[#3d4a32]">Customize →</button>}
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}

// The trip-day critique: no cut nagging, just protein-first, budget-aware,
// no-guilt guidance that matches the vacation dashboard's voice.
function vacationCritique(vb, totals, proteinTarget) {
  const gotP = Math.round(totals.protein)
  const shortP = Math.max(0, proteinTarget - gotP)
  const points = [`${gotP}g protein in — anchor each meal with a lean protein${shortP ? `, about ${shortP}g to go` : ''}.`]
  if (vb?.budget != null) {
    points.push(vb.remaining >= 0
      ? `${vb.remaining.toLocaleString()} cal left of your ${vb.budget.toLocaleString()} trip budget — pace it across the days left.`
      : `${(-vb.remaining).toLocaleString()} cal past your banked buffer — ease back to protein and water, no guilt.`)
  }
  if (vb?.bigDay) points.push('Big day — slow down and hydrate; you can’t productively spend a weekend’s buffer in one sitting.')
  const ok = !vb || vb.remaining == null || vb.remaining >= 0
  return {
    tone: ok ? 'good' : 'warn',
    headline: ok
      ? 'On the trip — enjoy it deliberately. Protein first, one indulgence at a time, water between.'
      : 'Past the buffer — no guilt. Ease off, hydrate, and we reset clean when you’re home.',
    points,
  }
}

// Full-screen day review: protein/calorie totals, an honest critique, and the
// food grouped by auto-assigned meal. Keeps the dashboard card light.
function FoodReview({ state, dateIso, day, proteinTarget, onRemove, onReset, onMove, onClose }) {
  const [confirmReset, setConfirmReset] = useState(false)
  const [movingIdx, setMovingIdx] = useState(null) // entry being reassigned to a meal
  const totals = dayTotals(day)
  const ct = calorieTarget(state)
  // On a trip the strict cut target doesn't apply — mirror the dashboard's
  // banked-budget, no-guilt framing instead of nagging against the ceiling.
  const vac = activeVacation(state, dateIso)
  const vb = vac ? vacationBudget(state, dateIso, vac) : null
  const crit = vac ? vacationCritique(vb, totals, proteinTarget) : dayCritique(state, dateIso, proteinTarget)
  const log = day.food || []
  const byMeal = MEAL_ORDER
    .map((m) => ({ meal: m, rows: log.map((e, i) => ({ e, i })).filter(({ e }) => (e.meal || mealForTime(new Date(e.ts))) === m) }))
    .filter((g) => g.rows.length)
  const critBg = crit.tone === 'good' ? 'bg-[#eef0e6] text-[#3d4a32]'
    : crit.tone === 'bad' ? 'bg-[#f6e3d8] text-[#9a4a22]'
    : crit.tone === 'warn' ? 'bg-[#f6eed8] text-[#866a1c]'
    : 'bg-[#f3efe6] text-[#6f6a5d]'
  return createPortal(
    <div className="fixed inset-0 z-50 overflow-y-auto overscroll-none bg-[#f1ede4] sk-takeover-in">
      <div className="mx-auto max-w-xl px-5 pb-16 pt-6">
        <button onClick={onClose} className="mb-4 inline-flex items-center gap-1 text-sm font-medium text-[#6f6a5d]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>Back
        </button>
        <h1 className="font-display text-[24px] font-semibold text-[#23211c]">Today's food</h1>

        <div className="mt-3 grid grid-cols-2 gap-3">
          <div className="rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] px-4 py-3">
            <p className="text-[11px] uppercase tracking-[0.18em] text-[#a39c8d]">Protein</p>
            <p className="font-display text-[22px] font-semibold text-[#23211c]">{Math.round(totals.protein)}<span className="text-[13px] font-normal text-[#8a8474]"> / {proteinTarget}g</span></p>
          </div>
          <div className="rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] px-4 py-3">
            <p className="text-[11px] uppercase tracking-[0.18em] text-[#a39c8d]">Calories</p>
            <p className="font-display text-[22px] font-semibold text-[#23211c]">{totals.kcal}{vac
              ? (vb?.maintenance ? <span className="text-[13px] font-normal text-[#8a8474]"> / {vb.maintenance} to maintain</span> : null)
              : (ct && <span className="text-[13px] font-normal text-[#8a8474]"> / {ct.ceiling}</span>)}</p>
          </div>
        </div>

        {vb?.budget != null && (
          <div className="mt-2 rounded-2xl border border-[#cdd4bb] bg-[#eef0e6] px-4 py-2.5">
            <p className="text-[12px] leading-snug text-[#4a5238]">
              <span className="font-semibold">{Math.max(0, vb.remaining).toLocaleString()}</span> cal left of your {vb.budget.toLocaleString()} trip budget · {vb.daysLeft} day{vb.daysLeft === 1 ? '' : 's'} left
            </p>
          </div>
        )}

        <div className="mt-2 grid grid-cols-4 gap-2 rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] px-4 py-2.5 text-center">
          {[
            { lbl: 'Carbs', v: totals.carbs, target: null, tone: '' },
            { lbl: 'Fat', v: totals.fat, target: null, tone: '' },
            { lbl: 'Fiber', v: totals.fiber, target: FIBER_TARGET, tone: totals.fiber >= FIBER_TARGET ? 'text-[#5b6745]' : '' },
            { lbl: 'Sugar', v: totals.sugar, target: SUGAR_LIMIT, tone: totals.sugar > SUGAR_LIMIT ? 'text-[#b0552a]' : '' },
          ].map(({ lbl, v, target, tone }) => (
            <div key={lbl}>
              <p className="text-[10px] uppercase tracking-wider text-[#a39c8d]">{lbl}</p>
              <p className={`text-[15px] font-semibold ${tone || 'text-[#23211c]'}`}>{Math.round(v)}<span className="text-[11px] font-normal text-[#8a8474]">{target ? ` / ${target}g` : 'g'}</span></p>
            </div>
          ))}
        </div>
        {totals.count > 0 && totals.fiber < FIBER_TARGET && (
          <p className="mt-1.5 px-1 text-[12px] text-[#8a7a4a]">
            Fiber's at {Math.round(totals.fiber)}g — aim for ~{FIBER_TARGET}g. Add berries, oats, beans, or veg to close the gap; it blunts hunger and steadies blood sugar.
          </p>
        )}
        {!vac && totals.sugar > SUGAR_LIMIT && (
          <p className="mt-1.5 px-1 text-[12px] text-[#b0552a]">
            Sugar's at {Math.round(totals.sugar)}g — over the {SUGAR_LIMIT}g cap. Fruit is fine; it's the desserts and sweetened drinks to rein in.
          </p>
        )}

        <div className={`mt-3 rounded-2xl px-4 py-3 ${critBg}`}>
          <p className="text-[14px] font-medium leading-snug">{crit.headline}</p>
          {crit.points?.length > 0 && (
            <ul className="mt-2 space-y-1.5 border-t border-current/10 pt-2">
              {crit.points.map((p, i) => (
                <li key={i} className="flex gap-1.5 text-[13px] leading-snug"><span className="opacity-60">—</span><span>{p}</span></li>
              ))}
            </ul>
          )}
        </div>

        <div className="mt-6 space-y-6">
          {byMeal.length === 0 && <p className="text-[14px] text-[#8a8474]">Nothing logged yet.</p>}
          {byMeal.map(({ meal, rows }) => {
            const mp = Math.round(rows.reduce((n, { e }) => n + (e.protein || 0), 0) * 10) / 10
            const mc = rows.reduce((n, { e }) => n + (e.kcal || 0), 0)
            return (
              <div key={meal}>
                <div className="flex items-baseline justify-between">
                  <h2 className="font-display text-[17px] font-semibold text-[#23211c]">{MEAL_LABEL[meal]}</h2>
                  <span className="text-[12px] text-[#8a8474]">{mp}g protein · {mc} cal</span>
                </div>
                <div className="mt-2 space-y-1.5">
                  {rows.map(({ e, i }) => (
                    <div key={i} className={`rounded-xl border px-3 py-2.5 ${e.unhealthy ? 'border-[#e8cfa3] bg-[#fbf3e6]' : 'border-[#e6dfd0] bg-[#fbf9f3]'}`}>
                      <div className="flex items-center justify-between">
                        <span className="text-[14px] text-[#3a382f]">
                          {e.unhealthy && <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-[#c9742e] align-middle" />}
                          {e.name}{e.qty > 1 && <span className="text-[#8a8474]"> ×{e.qty}</span>}
                          <span className="ml-2 text-[12px] text-[#a39c8d]">{e.provisional ? '~' : ''}{e.protein}g · {e.kcal} cal</span>
                        </span>
                        <div className="flex items-center gap-3">
                          <button onClick={() => setMovingIdx(movingIdx === i ? null : i)} className="text-[12px] font-medium text-[#9aa581]">Move</button>
                          <button onClick={() => onRemove(i)} aria-label="Remove" className="text-[16px] leading-none text-[#bdb6a5] hover:text-[#8a5a1e]">×</button>
                        </div>
                      </div>
                      {movingIdx === i && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {MEAL_ORDER.map((m) => (
                            <Chip key={m} small on={meal === m} onClick={() => { onMove(i, m); setMovingIdx(null) }}>{MEAL_LABEL[m]}</Chip>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>

        {log.length > 0 && (
          <div className="mt-8 text-center">
            {confirmReset ? (
              <span className="text-[13px] text-[#8a8474]">Clear all of today's food?{' '}
                <button onClick={() => { onReset(); setConfirmReset(false); onClose() }} className="font-semibold text-[#b0552a]">Reset</button>{' · '}
                <button onClick={() => setConfirmReset(false)} className="text-[#8a8474]">Cancel</button>
              </span>
            ) : (
              <button onClick={() => setConfirmReset(true)} className="text-[13px] text-[#b3ac9c] hover:text-[#8a5a1e]">Reset today's food</button>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}

// Quick-add a new food. Protein optional — without it, the item logs provisional
// and gets its numbers filled later (matches the offline "name only" decision).
// A single macro number field. Defined at module scope (NOT inside AddFoodForm)
// so it isn't recreated every render — recreating it remounts the input and drops
// focus after each keystroke.
function MacroField({ label, value, onChange }) {
  return (
    <label className="flex flex-col gap-0.5">
      <span className="text-[10px] uppercase tracking-wider text-[#a39c8d]">{label}</span>
      <input value={value} onChange={(e) => onChange(e.target.value)} inputMode="decimal" placeholder="—"
        className="w-full rounded-lg border border-[#ddd5c5] bg-white px-2 py-1.5 text-center text-sm outline-none focus:border-[#3d4a32]" />
    </label>
  )
}
// Full-screen camera barcode scanner. ZXing is dynamically imported so the ~big
// decoder only loads when you actually scan (keeps the initial bundle lean).
// Prefers the rear camera; degrades to a clear message on permission/hardware.
function BarcodeScanner({ onDetected, onClose }) {
  const videoRef = useRef(null)
  const [error, setError] = useState(null)
  useEffect(() => {
    let stopped = false, controls = null
    ;(async () => {
      try {
        const { BrowserMultiFormatReader } = await import('@zxing/browser')
        const reader = new BrowserMultiFormatReader()
        controls = await reader.decodeFromConstraints({ video: { facingMode: 'environment' } }, videoRef.current, (result, _err, ctrls) => {
          if (stopped || !result) return
          stopped = true; ctrls.stop(); onDetected(result.getText())
        })
      } catch (e) {
        setError(e?.name === 'NotAllowedError' || e?.name === 'NotFoundError' ? 'denied' : 'error')
      }
    })()
    return () => { stopped = true; try { controls?.stop() } catch { /* noop */ } }
  }, [onDetected])
  return createPortal(
    <div className="fixed inset-0 z-[70] bg-black">
      <video ref={videoRef} className="h-full w-full object-cover" playsInline muted autoPlay />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="h-36 w-72 rounded-2xl border-2 border-white/85 shadow-[0_0_0_9999px_rgba(0,0,0,0.5)]" />
      </div>
      <div className="absolute inset-x-0 top-0 flex items-center justify-between p-4">
        <span className="rounded-full bg-black/40 px-3 py-1.5 text-[13px] font-medium text-white backdrop-blur">Point at a barcode</span>
        <button onClick={onClose} className="rounded-full bg-white/20 px-3.5 py-1.5 text-[13px] font-semibold text-white backdrop-blur active:scale-95">Cancel</button>
      </div>
      {error && (
        <div className="absolute inset-x-0 bottom-0 bg-black/80 px-5 py-6 text-center">
          <p className="text-[14px] leading-relaxed text-white">
            {error === 'denied' ? 'No camera access. Allow the camera in your browser/site settings, or just enter the food by hand.' : "Couldn't start the camera. Enter the food by hand instead."}
          </p>
          <button onClick={onClose} className="mt-4 w-full rounded-full bg-white px-4 py-2.5 text-[14px] font-semibold text-black">Enter by hand</button>
        </div>
      )}
    </div>,
    document.body
  )
}

function AddFoodForm({ defaultLoc, onAdd, onBuild, onCancel, autoScan }) {
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('1')
  const [unit, setUnit] = useState('serving')
  const [kcal, setKcal] = useState('')
  const [protein, setProtein] = useState('')
  const [carbs, setCarbs] = useState('')
  const [fat, setFat] = useState('')
  const [fiber, setFiber] = useState('')
  const [sugar, setSugar] = useState('')
  const [group, setGroup] = useState('Snacks')
  const [foodLoc, setFoodLoc] = useState(defaultLoc || 'home')
  const [scanning, setScanning] = useState(!!autoScan) // opened straight into scan mode?
  const [scanStatus, setScanStatus] = useState(null) // 'loading' | 'ok' | 'sparse' | 'notfound' | 'error'
  const [aiOpen, setAiOpen] = useState(false)   // "fill from AI" paste panel
  const [aiText, setAiText] = useState('')
  const [aiCopied, setAiCopied] = useState(false)
  const num = (v) => (v === '' ? undefined : Number(v))
  const set = (v, fn) => fn(v == null ? '' : String(v))
  const aiParsed = useMemo(() => (aiText.trim() ? parseFoodItem(aiText) : null), [aiText])
  const copyAiPrompt = async () => {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(SINGLE_FOOD_PROMPT)
      else { const ta = document.createElement('textarea'); ta.value = SINGLE_FOOD_PROMPT; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove() }
      setAiCopied(true); setTimeout(() => setAiCopied(false), 1600)
    } catch { /* ignore */ }
  }
  // Pull the parsed macros into the form fields so you review + tweak before saving.
  const applyAi = () => {
    if (!aiParsed?.ok) return
    const it = aiParsed.item
    if (it.name) setName(it.name)
    const pp = parsePortion(it.portion); if (pp.amount) setAmount(pp.amount); if (FOOD_UNITS.includes(pp.unit)) setUnit(pp.unit)
    set(it.kcal, setKcal); set(it.protein, setProtein); set(it.carbs, setCarbs)
    set(it.fat, setFat); set(it.fiber, setFiber); set(it.sugar, setSugar)
    setAiOpen(false); setAiText('')
  }
  // A scanned barcode → Open Food Facts → prefill the fields, then you review + Add.
  async function onScanned(code) {
    setScanning(false); setScanStatus('loading')
    try {
      const f = await lookupBarcode(code)
      if (!f) { setScanStatus('notfound'); return }
      if (f.name) setName(f.name)
      const pp = parsePortion(f.portion); setAmount(pp.amount); if (FOOD_UNITS.includes(pp.unit)) setUnit(pp.unit)
      if (f.sparse) { setScanStatus('sparse'); return }
      set(f.kcal, setKcal); set(f.protein, setProtein); set(f.carbs, setCarbs)
      set(f.fat, setFat); set(f.fiber, setFiber); set(f.sugar, setSugar)
      setScanStatus('ok')
    } catch { setScanStatus('error') }
  }
  return (
    <div className="space-y-2 rounded-2xl border border-[#e0d9c9] bg-[#fbf9f3] p-3">
      <button onClick={() => { setScanStatus(null); setScanning(true) }}
        className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#cdd4bb] bg-[#eef0e6] px-3 py-2 text-[13px] font-semibold text-[#3d4a32] active:scale-[0.99]">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 5v14M7 5v14M11 5v14M15 5v14M19 5v14M22 5v14" /></svg>
        Scan a barcode
      </button>
      {scanStatus && (
        <p className={`text-[12px] leading-snug ${scanStatus === 'error' || scanStatus === 'notfound' ? 'text-[#b0552a]' : scanStatus === 'loading' ? 'text-[#8a8474]' : 'text-[#5b6745]'}`}>
          {scanStatus === 'loading' ? 'Looking it up…'
            : scanStatus === 'ok' ? 'Found it — review the numbers and Add.'
            : scanStatus === 'sparse' ? 'Found the product, but it has no macros — fill them in.'
            : scanStatus === 'notfound' ? "Not in the food database. Enter it by hand — it'll be saved for next time."
            : "Couldn't reach the database (offline?). Enter it by hand."}
        </p>
      )}
      {scanning && <BarcodeScanner onDetected={onScanned} onClose={() => setScanning(false)} />}

      {/* Fill from AI: send ChatGPT/Claude a photo or description, paste its JSON,
          and the fields below pre-fill for you to review and Add. */}
      <button onClick={() => setAiOpen((v) => !v)}
        className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#cdd4bb] bg-[#eef0e6] px-3 py-2 text-[13px] font-semibold text-[#3d4a32] active:scale-[0.99]">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l1.6 4L18 8l-4 1.4L12 13l-1.6-3.6L6 8l4.4-1zM18 14l.9 2 2.1.9-2.1.9L18 20l-.9-2.2-2.1-.9 2.1-.9z" /></svg>
        Fill from AI (photo → macros)
      </button>
      {aiOpen && (
        <div className="space-y-2 rounded-lg border border-[#e0d9c9] bg-white p-2.5">
          <p className="text-[12px] leading-snug text-[#6b6857]">Copy the prompt, send ChatGPT/Claude a photo or description of the food, then paste its JSON reply here.</p>
          <button onClick={copyAiPrompt} className="w-full rounded-lg bg-[#3d4a32] px-3 py-1.5 text-[12px] font-semibold text-[#f4f1e8] active:scale-[0.99]">{aiCopied ? 'Copied!' : 'Copy the prompt'}</button>
          <textarea value={aiText} onChange={(e) => setAiText(e.target.value)} rows={3} placeholder='Paste the JSON, e.g. {"name":"...","kcal":...}'
            className="w-full resize-y rounded-lg border border-[#ddd5c5] bg-white px-2.5 py-1.5 text-[12px] text-[#23211c] outline-none focus:border-[#3d4a32]" />
          {aiParsed && !aiParsed.ok && <p className="text-[11px] text-[#b0552a]">{aiParsed.error}</p>}
          {aiParsed?.ok && (
            <button onClick={applyAi} className="w-full rounded-lg border border-[#cdd4bb] bg-[#eef0e6] px-3 py-1.5 text-[12px] font-semibold text-[#3d4a32]">
              Use: {aiParsed.item.name || 'this food'} · {Math.round(aiParsed.item.protein)}g P, {Math.round(aiParsed.item.kcal)} cal
            </button>
          )}
        </div>
      )}

      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Food name"
        className="w-full rounded-lg border border-[#ddd5c5] bg-white px-2.5 py-1.5 text-sm outline-none focus:border-[#3d4a32]" />
      <div className="flex gap-2">
        <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="1" aria-label="Portion amount"
          className="w-16 shrink-0 rounded-lg border border-[#ddd5c5] bg-white px-2 py-1.5 text-center text-sm outline-none focus:border-[#3d4a32]" />
        <select value={unit} onChange={(e) => setUnit(e.target.value)} aria-label="Portion unit"
          className="min-w-0 flex-1 rounded-lg border border-[#ddd5c5] bg-white px-2.5 py-1.5 text-sm text-[#23211c] outline-none focus:border-[#3d4a32]">
          {FOOD_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
        </select>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <MacroField label="cal" value={kcal} onChange={setKcal} />
        <MacroField label="protein" value={protein} onChange={setProtein} />
        <MacroField label="carbs" value={carbs} onChange={setCarbs} />
        <MacroField label="fat" value={fat} onChange={setFat} />
        <MacroField label="fiber" value={fiber} onChange={setFiber} />
        <MacroField label="sugar" value={sugar} onChange={setSugar} />
      </div>
      <div>
        <p className="mb-1 text-[10px] uppercase tracking-wider text-[#a39c8d]">Where</p>
        <div className="flex flex-wrap gap-1.5">
          {FOOD_LOCS.map(([v, lbl]) => <Chip key={v} small on={foodLoc === v} onClick={() => setFoodLoc(v)}>{lbl}</Chip>)}
        </div>
      </div>
      <div>
        <p className="mb-1 text-[10px] uppercase tracking-wider text-[#a39c8d]">Category</p>
        <div className="flex flex-wrap gap-1.5">
          {GROUP_ORDER.filter((g) => g !== 'Other').map((g) => <Chip key={g} small on={group === g} onClick={() => setGroup(g)}>{g}</Chip>)}
        </div>
      </div>
      <div className="flex items-center gap-2 pt-1">
        <button disabled={!name.trim()} onClick={() => onAdd({ name: name.trim(), portion: `${(amount || '1').trim()} ${unit}`, kcal: num(kcal), protein: num(protein), carbs: num(carbs), fat: num(fat), fiber: num(fiber), sugar: num(sugar), group, loc: foodLoc })}
          className="rounded-full bg-[#3d4a32] px-4 py-1.5 text-[13px] font-semibold text-[#f4f1e8] disabled:opacity-40">Add &amp; log</button>
        <button onClick={onCancel} className="px-2 py-1.5 text-[13px] text-[#8a8474]">Cancel</button>
      </div>
      {onBuild && (
        <button onClick={() => onBuild({ name: name.trim(), loc: foodLoc, group })} className="text-[12px] font-medium text-[#3d4a32]">
          Build a recipe from your foods (e.g. berries + yogurt) →
        </button>
      )}
      <p className="text-[11px] leading-snug text-[#a39c8d]">Leave numbers blank to log provisionally and fill them in later.</p>
    </div>
  )
}

// A clear primary/secondary CTA for opening a guided skincare routine.
function SkinStart({ label, done, primary, locked, hint, onClick }) {
  // Locked outside its window — not startable, with a hint for when it opens.
  if (locked && !done) {
    return (
      <div aria-disabled="true" className="flex w-full items-center justify-between rounded-2xl border border-[#e0d9c9] bg-[#f1ede4] px-4 py-3 text-left opacity-75">
        <span className="text-[15px] font-semibold text-[#a39c8d]">{label}</span>
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-[#a39c8d]">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
          {hint}
        </span>
      </div>
    )
  }
  return (
    <button onClick={onClick}
      className={`flex w-full items-center justify-between rounded-2xl px-4 py-3 text-left transition active:scale-[0.99] ${
        primary ? 'bg-[#3d4a32] text-[#f4f1e8]' : 'border border-[#e0d9c9] bg-[#f3efe6] text-[#4a463c] hover:bg-[#ebe6da]'
      }`}>
      <span className="text-[15px] font-semibold">{label}</span>
      {done
        ? <span className={`text-[12px] font-medium ${primary ? 'text-[#cfd6bd]' : 'text-[#5b6745]'}`}>Done today</span>
        : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>}
    </button>
  )
}

// Manage which products are in the routine vs the shopping list.
function ProductsModal({ profile, onClose, onSave, onSensitive }) {
  const [owned, setOwned] = useState(() => [...(profile.skincare?.ownedProducts || [])])
  const sensitive = !!profile.skincare?.sensitive
  const toggle = (id) => setOwned((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]))
  // Shave is always owned and not user-managed here.
  const list = PRODUCTS.filter((p) => p.id !== 'shave')
  const inRoutine = list.filter((p) => owned.includes(p.id))
  const shopping = list.filter((p) => !owned.includes(p.id))

  const Row = ({ p }) => {
    const on = owned.includes(p.id)
    return (
      <button onClick={() => toggle(p.id)} className="flex w-full items-center justify-between gap-3 py-3 text-left">
        <div className="min-w-0">
          <p className="text-[14px] font-semibold text-[#23211c]">{p.name}</p>
          {p.why && <p className="text-[12px] text-[#8a8474]">{p.why}</p>}
          {p.suggest && <p className="mt-0.5 text-[12px] text-[#6b7355]">Try: {p.suggest}</p>}
        </div>
        <span className={`shrink-0 rounded-full px-3 py-1.5 text-[12px] font-medium ${on ? 'bg-[#3d4a32] text-[#f4f1e8]' : 'border border-[#d8d1c2] bg-white text-[#4a463c]'}`}>
          {on ? 'Owned' : 'Add'}
        </span>
      </button>
    )
  }

  // Portal to <body> so `fixed` pins to the viewport, not a transformed ancestor.
  // Opened from the (scrolled) skin journey, an un-portaled modal renders far
  // off-screen — which reads as "clicking Manage products does nothing".
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-3 sm:items-center fade-in" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl bg-[#f4f1ea] p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <h3 className="font-display text-2xl font-semibold text-[#23211c]">Your products</h3>
            <p className="mt-1 text-[13px] text-[#8a8474]">Only what you own appears in your routine. Actives unlock gradually.</p>
          </div>
          <button onClick={onClose} className="text-2xl leading-none text-[#a39c8d]">×</button>
        </div>

        {/* Skin state right now — flip to Reacting and the app eases your actives
            (spaces out BHA/adapalene) until your barrier settles. Applies live. */}
        {onSensitive && (
          <div className="mt-5 rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] px-4 py-3">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[13px] font-semibold text-[#23211c]">How's your skin right now?</p>
              <div className="flex items-center gap-1.5">
                <Chip small on={!sensitive} onClick={() => onSensitive(false)}>Calm</Chip>
                <Chip small on={sensitive} onClick={() => onSensitive(true)}>Reacting</Chip>
              </div>
            </div>
            {sensitive && <p className="mt-2 text-[12px] leading-snug text-[#b08a3a]">Easing your actives — spacing BHA and adapalene out until your skin settles.</p>}
          </div>
        )}

        <p className="mt-5 text-[11px] uppercase tracking-[0.18em] text-[#a39c8d]">In your routine</p>
        <div className="divide-y divide-[#ece6da]">
          {inRoutine.length ? inRoutine.map((p) => <Row key={p.id} p={p} />) : <p className="py-3 text-[13px] text-[#8a8474]">Nothing yet — add from the list below.</p>}
        </div>

        <p className="mt-5 text-[11px] uppercase tracking-[0.18em] text-[#a39c8d]">Shopping list</p>
        <div className="divide-y divide-[#ece6da]">
          {shopping.length ? shopping.map((p) => <Row key={p.id} p={p} />) : <p className="py-3 text-[13px] text-[#8a8474]">You own everything on the catalog.</p>}
        </div>

        <p className="mt-5 text-[11px] uppercase tracking-[0.18em] text-[#a39c8d]">What not to do</p>
        <ul className="mt-2 flex flex-col gap-1.5">
          {SKIN_CAUTIONS.map((c, i) => (
            <li key={i} className="flex gap-2 text-[12px] leading-snug text-[#6b6857]">
              <span className="mt-[2px] text-[#b0552a]">·</span><span>{c}</span>
            </li>
          ))}
        </ul>

        <div className="mt-5 flex gap-2">
          <button onClick={onClose} className="flex-1 rounded-full border border-[#d8d1c2] bg-white py-2.5 text-sm font-medium text-[#4a463c]">Cancel</button>
          <button onClick={() => onSave(owned)} className="flex-1 rounded-full bg-[#3d4a32] py-2.5 text-sm font-semibold text-[#f4f1e8] active:scale-95">Save</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

// Manage the daily supplement stack: toggle which are in the routine, add custom
// ones, set each to morning/evening + with-food. Saves to profile.supps.
// Editable daily targets — calories, protein, fat, fiber, water. Carbs are shown
// as the computed remainder. These are the user's numbers; the auto-TDEE estimate
// only advises (at the weekly review), it never changes them here.
function TargetsModal({ profile, onClose, onSave }) {
  const cur = { ...DEFAULT_TARGETS, ...(profile.targets || {}) }
  const [kcal, setKcal] = useState(String(cur.kcal))
  const [protein, setProtein] = useState(String(cur.protein))
  const [fat, setFat] = useState(String(cur.fat))
  const [fiber, setFiber] = useState(String(cur.fiberMin))
  const [waterMl, setWaterMl] = useState(String(cur.waterMl))
  const num = (v) => { const x = parseInt(v, 10); return Number.isFinite(x) && x >= 0 ? x : 0 }
  const carbs = Math.max(0, Math.round((num(kcal) - num(protein) * 4 - num(fat) * 9) / 4))
  const reset = () => { setKcal(String(DEFAULT_TARGETS.kcal)); setProtein(String(DEFAULT_TARGETS.protein)); setFat(String(DEFAULT_TARGETS.fat)); setFiber(String(DEFAULT_TARGETS.fiberMin)); setWaterMl(String(DEFAULT_TARGETS.waterMl)) }
  const save = () => onSave({ ...cur, kcal: num(kcal), protein: num(protein), fat: num(fat), fiberMin: num(fiber), waterMl: num(waterMl) })

  const rows = [
    { label: 'Calories', value: kcal, set: setKcal, unit: 'kcal', hint: 'Program range 1,900–2,000' },
    { label: 'Protein', value: protein, set: setProtein, unit: 'g', hint: 'Floor to hit each day' },
    { label: 'Fat', value: fat, set: setFat, unit: 'g', hint: 'Range 55–65' },
    { label: 'Fiber', value: fiber, set: setFiber, unit: 'g', hint: 'Aim 25–35' },
    { label: 'Water', value: waterMl, set: setWaterMl, unit: 'ml', hint: '~2–3 L' },
  ]

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-3 sm:items-center fade-in" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl bg-[#f4f1ea] p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <h3 className="font-display text-2xl font-semibold text-[#23211c]">Daily targets</h3>
            <p className="mt-1 text-[13px] text-[#8a8474]">Your editable targets. Carbs fill the rest of the calories.</p>
          </div>
          <button onClick={onClose} className="text-2xl leading-none text-[#a39c8d]">×</button>
        </div>

        <div className="mt-5 space-y-2.5">
          {rows.map((r) => (
            <div key={r.label} className="flex items-center justify-between gap-3 rounded-2xl border border-[#e0d9c9] bg-[#fbf9f3] px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-[14px] font-medium text-[#23211c]">{r.label}</p>
                <p className="text-[11px] text-[#9a9482]">{r.hint}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <input type="number" inputMode="numeric" value={r.value} onChange={(e) => r.set(e.target.value)}
                  className="w-20 rounded-lg border border-[#ddd5c5] bg-white px-2.5 py-1.5 text-right text-[15px] font-semibold tabular-nums text-[#23211c] outline-none focus:border-[#3d4a32]" />
                <span className="w-7 text-[12px] text-[#8a8474]">{r.unit}</span>
              </div>
            </div>
          ))}
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-dashed border-[#d8d1c2] px-3.5 py-2.5">
            <div>
              <p className="text-[14px] font-medium text-[#6f6a5d]">Carbs</p>
              <p className="text-[11px] text-[#9a9482]">Computed from the rest</p>
            </div>
            <span className="text-[15px] font-semibold tabular-nums text-[#6f6a5d]">{carbs} g</span>
          </div>
        </div>

        <p className="mt-3 text-[11px] leading-snug text-[#9a9482]">The app's auto-estimate adapts from your logs and will suggest adjustments at your weekly review — it never changes these for you.</p>

        <div className="mt-4 flex items-center gap-2">
          <button onClick={reset} className="rounded-full px-3 py-2.5 text-[13px] font-medium text-[#8a8474]">Reset</button>
          <button onClick={onClose} className="flex-1 rounded-full border border-[#d8d1c2] bg-white py-2.5 text-sm font-medium text-[#4a463c]">Cancel</button>
          <button onClick={save} className="flex-1 rounded-full bg-[#3d4a32] py-2.5 text-sm font-semibold text-[#f4f1e8] active:scale-95">Save</button>
        </div>
      </div>
    </div>,
    document.body
  )
}

// Measured metabolism (TDEE) — back-calculated from the owner's OWN logs by the
// energy-balance law over their most consistent logging stretch (see
// metabolism.js). Honest about uncertainty and under-reporting; "Use this"
// writes profile.activity so the whole calorie engine inherits the personal
// number, surviving the current sparse-logging period.
function MetabolismModal({ state, today, onClose, onCalibrate, onSetTarget }) {
  const m = measuredMetabolism(state)
  const prof = state.profile || {}
  const [cutRate, setCutRate] = useState(500)
  const [applied, setApplied] = useState(false)
  const round10 = (x) => Math.round(x / 10) * 10
  const curTarget = macroTargets(state).kcal
  const fd = (iso) => { const [y, mo, d] = iso.split('-').map(Number); return `${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][mo - 1]} ${d}` }
  const confTone = { high: 'bg-[#3d4a32] text-[#f4f1e8]', medium: 'bg-[#e7d3b2] text-[#8a5a1e]', low: 'bg-[#e0d9c9] text-[#6f6a5d]' }
  const lossTxt = !m.ok ? '' : m.lossPerWeek < 0 ? `lost ${Math.abs(m.lossPerWeek)} kg/wk` : m.lossPerWeek > 0 ? `gained ${m.lossPerWeek} kg/wk` : 'held steady'
  const cutTarget = m.ok ? round10(m.maintenance - cutRate) : null

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-3 sm:items-center fade-in" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl bg-[#f4f1ea] p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <h3 className="font-display text-2xl font-semibold text-[#23211c]">Your metabolism</h3>
            <p className="mt-1 text-[13px] text-[#8a8474]">Measured from your own logs, not a formula.</p>
          </div>
          <button onClick={onClose} className="text-2xl leading-none text-[#a39c8d]">×</button>
        </div>

        {!m.ok ? (
          <div className="mt-5 rounded-2xl border border-[#e0d9c9] bg-[#fbf9f3] px-4 py-4 text-[13px] leading-relaxed text-[#6b6857]">
            <p className="font-medium text-[#23211c]">Not enough consistent data yet.</p>
            <p className="mt-2">To measure your true maintenance I need a stretch of at least <span className="font-semibold">8 weigh-ins</span> and <span className="font-semibold">7 fully-logged days</span> (diet marked “Closed”, or a full day of food) spanning two weeks or more. It reads your <span className="font-semibold">history</span>, so your recent gaps are fine — an older consistent run works.</p>
            <p className="mt-2 text-[#8a8474]">The denser and longer that run, the tighter the estimate.</p>
          </div>
        ) : (
          <>
            <div className="mt-5 rounded-2xl border border-[#d6dfc5] bg-[#eef0e6] px-4 py-4">
              <div className="flex items-center justify-between">
                <p className="text-[11px] uppercase tracking-[0.18em] text-[#7d8a5f]">Maintenance</p>
                <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${confTone[m.confidence]}`}>{m.confidence} confidence</span>
              </div>
              <p className="mt-1 font-display text-[#23211c]">
                <span className="text-[34px] font-semibold tabular-nums">{m.maintenance.toLocaleString()}</span>
                <span className="ml-1 text-[14px] text-[#8a8474]">± {m.band} kcal/day</span>
              </p>
              <p className="mt-0.5 text-[12px] text-[#6f6a5d]">Likely {m.low.toLocaleString()}–{m.high.toLocaleString()} kcal to hold your weight.</p>
            </div>

            {(m.underReport || m.overState) && (
              <div className="mt-3 rounded-2xl border border-[#e0c9a8] bg-[#f7ecd6] px-4 py-3 text-[12.5px] leading-snug text-[#8a5a1e]">
                {m.underReport
                  ? 'This came out suspiciously low — below what your body burns at rest. That usually means some days were under-logged. Treat it as a floor, log a clean two weeks, and re-measure.'
                  : 'This came out unusually high — likely an over-logged stretch or a water drop in the trend. Re-measure after a clean, steady run.'}
              </div>
            )}

            <div className="mt-3 space-y-2">
              <Row2 k="Window" v={`${fd(m.window.start)}–${fd(m.window.end)}`} sub={`${m.window.weighIns} weigh-ins · ${m.window.calDays} logged days · fit ${m.window.r2}`} />
              <Row2 k="Over that run" v={`${m.avgCal.toLocaleString()} kcal/day`} sub={`and you ${lossTxt} at ~${m.kg} kg`} />
              {m.bmr != null && <Row2 k="Resting burn (BMR)" v={`~${m.bmr.toLocaleString()} kcal`} sub={m.impliedActivity != null ? `your real output is ×${m.impliedActivity} that — activity + digestion` : 'formula estimate'} />}
            </div>

            {/* Set the daily calorie target FROM the measurement — this is what the
                food screen shows. A manual target otherwise overrides maintenance,
                so this is the explicit bridge the user applies. */}
            <div className="mt-3 rounded-2xl border border-[#d6dfc5] bg-[#eef0e6] px-3.5 py-3">
              <div className="flex items-center justify-between">
                <p className="text-[13px] font-medium text-[#23211c]">Daily calorie target</p>
                <span className="font-display text-[18px] font-semibold tabular-nums text-[#23211c]">{cutTarget.toLocaleString()}</span>
              </div>
              <div className="mt-2 flex gap-1.5">
                {[[250, '0.25'], [500, '0.45'], [750, '0.7']].map(([d, wk]) => (
                  <button key={d} onClick={() => { setCutRate(d); setApplied(false) }}
                    className={`flex-1 rounded-full px-2 py-1.5 text-[11.5px] font-semibold transition active:scale-95 ${cutRate === d ? 'bg-[#3d4a32] text-[#f4f1e8]' : 'border border-[#cdd6b8] text-[#4a553a]'}`}>
                    −{d} · {wk}/wk
                  </button>
                ))}
              </div>
              <p className="mt-2 text-[11px] text-[#8a8474]">
                Now set to {curTarget.toLocaleString()} kcal{curTarget >= m.maintenance ? ' — at or above maintenance, so not a deficit' : ` (~${Math.round((m.maintenance - curTarget) * 7 / 7700 * 100) / 100} kg/wk)`}.
              </p>
              <button onClick={() => { onSetTarget(cutTarget); setApplied(true) }}
                className="mt-2.5 w-full rounded-full bg-[#3d4a32] py-2 text-[13px] font-semibold text-[#f4f1e8] active:scale-95">
                {applied && curTarget === cutTarget ? 'Daily target set' : `Set my daily target to ${cutTarget.toLocaleString()}`}
              </button>
            </div>

            <p className="mt-4 text-[11px] leading-snug text-[#9a9482]">
              Two different things: <span className="font-medium text-[#6f6a5d]">“Use this as my maintenance”</span> stores your activity factor (used to auto-scale as your weight changes). <span className="font-medium text-[#6f6a5d]">“Set my daily target”</span> above is what changes the calorie limit on your food screen.
              {prof.measuredAt ? ` Last calibrated ${fd(prof.measuredAt)}.` : ''}
            </p>
            <div className="mt-3 flex items-center gap-2">
              <button onClick={onClose} className="flex-1 rounded-full border border-[#d8d1c2] bg-white py-2.5 text-sm font-medium text-[#4a463c]">Close</button>
              <button onClick={() => onCalibrate(calibrationPatch(m, today))} disabled={m.impliedActivity == null}
                className="flex-1 rounded-full bg-[#3d4a32] py-2.5 text-sm font-semibold text-[#f4f1e8] active:scale-95 disabled:opacity-40">
                {prof.measuredAt ? 'Re-calibrate' : 'Use this as my maintenance'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  )
}

// A labelled key/value row with a muted sub-line, for read-only detail lists.
function Row2({ k, v, sub }) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-2xl border border-[#e0d9c9] bg-[#fbf9f3] px-3.5 py-2.5">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-[#23211c]">{k}</p>
        {sub && <p className="text-[11px] leading-snug text-[#9a9482]">{sub}</p>}
      </div>
      <span className="shrink-0 text-[14px] font-semibold tabular-nums text-[#3a4230]">{v}</span>
    </div>
  )
}

// ChatGPT daily import — paste JSON, validate, preview the diff, confirm. Reuses
// the existing day/weight models via dailyImport.js; supports copying the ChatGPT
// instructions (generated from the schema) and undoing the last import.
function ImportModal({ today, state, onClose, onImport, onUndo }) {
  const [text, setText] = useState('')
  const [plan, setPlan] = useState(null) // { date, ops, unsupported, errors, payload } | { error: [...] }
  const [done, setDone] = useState(null) // counts after import
  const [copied, setCopied] = useState(false)
  const [undone, setUndone] = useState(false)
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return 'local' } })()

  const validate = () => {
    const parsed = parseImport(text, today)
    if (!parsed.ok) { setPlan({ error: parsed.errors }); return }
    setPlan({ ...planImport(state, parsed.payload), payload: parsed.payload })
  }
  const copyPrompt = async () => { try { await navigator.clipboard.writeText(buildImportPrompt(today, tz, state)); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch { } }
  const pasteClip = async () => { try { const t = await navigator.clipboard.readText(); if (t) { setText(t); setPlan(null) } } catch { } }
  const runImport = () => { const counts = onImport(plan.payload); setDone(counts || { created: 0, updated: 0, skipped: 0 }) }

  const grp = (a) => (plan?.ops || []).filter((o) => o.action === a)
  const creates = grp('create'), updates = grp('update'), skips = grp('skip'), planned = grp('planned'), errs = grp('error')
  const applyCount = creates.length + updates.length
  const SECTION = [
    { a: 'create', title: 'Will add', cls: 'text-[#3d4a32]', dot: 'bg-[#3d4a32]', ops: creates },
    { a: 'update', title: 'Will update', cls: 'text-[#8a5a1e]', dot: 'bg-[#c58a2a]', ops: updates },
    { a: 'skip', title: 'Already logged (skipped)', cls: 'text-[#8a8474]', dot: 'bg-[#cfc7b5]', ops: skips },
    { a: 'planned', title: 'Planned — not logged', cls: 'text-[#8a8474]', dot: 'bg-[#cfc7b5]', ops: planned },
    { a: 'error', title: 'Errors', cls: 'text-[#b5503f]', dot: 'bg-[#b5503f]', ops: errs },
  ]

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-3 sm:items-center fade-in" onClick={onClose}>
      <div className="flex max-h-[94vh] w-full max-w-md flex-col overflow-hidden rounded-3xl bg-[#f4f1ea]" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between px-6 pt-6">
          <div>
            <h3 className="font-display text-2xl font-semibold text-[#23211c]">Import from ChatGPT</h3>
            <p className="mt-1 text-[13px] text-[#8a8474]">Describe your day to ChatGPT, paste the JSON it returns.</p>
          </div>
          <button onClick={onClose} className="text-2xl leading-none text-[#a39c8d]">×</button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 pt-4">
          {!done ? (
            <>
              <button onClick={copyPrompt} className="mb-3 w-full rounded-full border border-[#d8d1c2] bg-white py-2.5 text-[13px] font-semibold text-[#3d4a32] active:scale-95">{copied ? 'Instructions copied ✓' : 'Copy ChatGPT instructions'}</button>
              <div className="relative">
                <textarea value={text} onChange={(e) => { setText(e.target.value); setPlan(null) }} rows={6}
                  placeholder={`Paste the JSON here…\n{"schemaVersion":"1.0","date":"${today}", …}`}
                  className="w-full resize-none rounded-2xl border border-[#ddd5c5] bg-white px-3.5 py-3 font-mono text-[12px] leading-snug text-[#23211c] outline-none focus:border-[#3d4a32]" />
              </div>
              <div className="mt-2 flex gap-2">
                <button onClick={pasteClip} className="flex-1 rounded-full border border-[#d8d1c2] bg-white py-2 text-[13px] font-medium text-[#4a463c] active:scale-95">Paste</button>
                {text && <button onClick={() => { setText(''); setPlan(null) }} className="rounded-full px-3 py-2 text-[13px] font-medium text-[#8a8474]">Clear</button>}
                <button onClick={validate} disabled={!text.trim()} className="flex-1 rounded-full bg-[#3d4a32] py-2 text-[13px] font-semibold text-[#f4f1e8] disabled:opacity-40 active:scale-95">Validate</button>
              </div>

              {plan?.error && (
                <div className="mt-3 rounded-2xl border border-[#e6c4bc] bg-[#f7e9e6] p-3">
                  {plan.error.map((e, i) => <p key={i} className="text-[13px] text-[#b5503f]">{e}</p>)}
                </div>
              )}

              {plan && !plan.error && (
                <div className="mt-3">
                  <p className="text-[12px] font-semibold uppercase tracking-wide text-[#a39c8d]">Preview · {plan.date}</p>
                  {SECTION.filter((s) => s.ops.length).map((s) => (
                    <div key={s.a} className="mt-2">
                      <p className={`text-[12px] font-semibold ${s.cls}`}>{s.title}</p>
                      <div className="mt-1 space-y-1">
                        {s.ops.map((o, i) => (
                          <div key={i} className="flex items-start gap-2">
                            <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${s.dot}`} />
                            <p className="text-[13px] text-[#33322c]"><span className="font-medium">{o.label}</span>{o.detail ? <span className="text-[#8a8474]"> — {o.detail}</span> : ''}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                  {plan.unsupported?.length > 0 && (
                    <div className="mt-2">
                      <p className="text-[12px] font-semibold text-[#b5503f]">Unsupported — reported, not imported</p>
                      <p className="mt-1 text-[13px] text-[#8a8474]">{plan.unsupported.join(', ')}</p>
                    </div>
                  )}
                  {!plan.ops.length && !plan.unsupported?.length && <p className="mt-2 text-[13px] text-[#8a8474]">Nothing to import — the JSON had no recognized categories.</p>}
                </div>
              )}
            </>
          ) : (
            <div className="py-4 text-center">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-[#3d4a32]">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#f4f1e8" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
              </div>
              <h4 className="font-display mt-3 text-[20px] font-semibold text-[#23211c]">Imported</h4>
              <p className="mt-1 text-[14px] text-[#5c5542]">{done.created} added · {done.updated} updated · {done.skipped} skipped</p>
              {!undone && <button onClick={() => { onUndo(); setUndone(true) }} className="mt-3 text-[13px] font-medium text-[#8a5a1e] underline">Undo this import</button>}
              {undone && <p className="mt-3 text-[13px] text-[#8a8474]">Import undone.</p>}
            </div>
          )}
        </div>

        <div className="shrink-0 border-t border-[#e6dfd0] px-6 py-4">
          {!done ? (
            <button onClick={runImport} disabled={!plan || plan.error || applyCount === 0} className="w-full rounded-full bg-[#3d4a32] py-3 text-[15px] font-semibold text-[#f4f1e8] disabled:opacity-40 active:scale-[0.99]">
              {plan && !plan.error ? `Import daily activity${applyCount ? ` (${applyCount})` : ''}` : 'Import daily activity'}
            </button>
          ) : (
            <button onClick={onClose} className="w-full rounded-full bg-[#3d4a32] py-3 text-[15px] font-semibold text-[#f4f1e8] active:scale-[0.99]">Done</button>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}

// Meal-prep checklist — shown on Sunday (full prep) and Wednesday (restock + midweek
// prep). Checkable, persisted per day. Includes safe-storage reminders.
function PrepCard({ prep, done, onToggle, onGroceries }) {
  const [showNotes, setShowNotes] = useState(false)
  const n = prep.items.length
  const got = prep.items.filter((it) => done[it.id]).length
  return (
    <div className="mt-3 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-4">
      <div className="flex items-baseline justify-between">
        <h3 className="font-display text-[17px] font-semibold text-[#23211c]">{prep.title}</h3>
        <span className="text-[12px] text-[#9a9482]">{got}/{n}</span>
      </div>
      <div className="mt-2 flex flex-col divide-y divide-[#ece5d7]">
        {prep.items.map((it) => {
          const isDone = !!done[it.id]
          return (
            <button key={it.id} onClick={() => (it.id === 'list' || it.id === 'shop' || it.id === 'restock' ? onGroceries() : onToggle(prep.key, it.id))}
              className="flex items-center gap-3 py-2.5 text-left active:opacity-70">
              <span onClick={(e) => { e.stopPropagation(); onToggle(prep.key, it.id) }}
                className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border ${isDone ? 'border-[#3d4a32] bg-[#3d4a32]' : 'border-[#cfc7b5]'}`}>
                {isDone && <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#f4f1e8" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>}
              </span>
              <span className={`min-w-0 flex-1 text-[14px] ${isDone ? 'text-[#b09a7a] line-through' : 'text-[#23211c]'}`}>{it.text}</span>
              {(it.id === 'list' || it.id === 'shop' || it.id === 'restock') && <span className="shrink-0 text-[11px] font-medium text-[#3d4a32]">Open</span>}
            </button>
          )
        })}
      </div>
      <button onClick={() => setShowNotes((v) => !v)} className="mt-2 text-[12px] font-medium text-[#3d4a32] active:opacity-70">{showNotes ? 'Hide' : 'Storage'} notes</button>
      {showNotes && (
        <ul className="mt-1.5 space-y-1">
          {STORAGE_NOTES.map((t, i) => <li key={i} className="text-[12px] leading-snug text-[#8a8474]">· {t}</li>)}
        </ul>
      )}
    </div>
  )
}

// Program meal plan — today's planned meals (A–G) with estimated macros, the
// computed planned-day total vs targets (only states "meets" from the math), and a
// one-tap log for each meal. Editable via the per-day meal plan editor.
function ProgramMealPlan({ state, profile, today, onLogMeal, onEdit, onOpenFood, onBrowse }) {
  const mt = macroTargets(state)
  const { rows, totals, meets } = planDayTotals(profile, today, { ...mt, kcalMin: mt.kcal - 100, kcalMax: mt.kcal + 50, fiberMin: mt.fiberMin })
  if (!rows.length) return null
  const logged = new Set((state.days?.[today]?.food || []).filter((e) => e.fromPlan).map((e) => `${e.id}:${e.meal}`))
  const line = `Planned ${totals.kcal} kcal · ${totals.protein}g P · ${totals.carbs}g C · ${totals.fat}g F · ${totals.fiber}g fiber`
  const verdict = meets.protein && meets.kcalInRange
    ? 'Computed: this plan hits protein and lands in your calorie range.'
    : `Computed: ${[!meets.protein ? `protein ${totals.protein}/${mt.protein}g` : null, !meets.kcalInRange ? `calories ${totals.kcal} vs ${mt.kcal}` : null].filter(Boolean).join(', ')} — adjust portions or swap a meal.`

  return (
    <div className="mt-3 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-4">
      <div className="flex items-baseline justify-between">
        <h3 className="font-display text-[17px] font-semibold text-[#23211c]">Today's meals</h3>
        <div className="flex items-center gap-3">
          <button onClick={onBrowse} className="text-[11px] font-medium text-[#3d4a32] active:opacity-70">Browse recipes</button>
          <button onClick={onEdit} className="text-[11px] font-medium text-[#8a8474] active:opacity-70">Edit plan</button>
        </div>
      </div>
      <div className="mt-2 flex flex-col divide-y divide-[#ece5d7]">
        {rows.map(({ slot, meal }) => {
          const isLogged = logged.has(`meal_${meal.id}:${slot}`)
          return (
            <div key={slot} className="flex items-center gap-3 py-2.5">
              <span className="w-16 shrink-0 text-[11px] font-medium uppercase tracking-wide text-[#9a9482]">{SLOT_LABEL[slot]}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-medium text-[#23211c]">{meal.name}{meal.customizable && <span className="text-[11px] font-normal text-[#a3894a]"> · customize</span>}</span>
                <span className="block text-[12px] text-[#8a8474]">~{meal.kcal} cal · {meal.protein}g P{meal.estimate ? ' · est' : ''}</span>
              </span>
              <button onClick={() => (isLogged ? onOpenFood() : onLogMeal(meal, slot))}
                className={`shrink-0 rounded-full px-3 py-1.5 text-[12px] font-semibold ${isLogged ? 'text-[#3d4a32]' : 'bg-[#3d4a32] text-[#f4f1e8] active:scale-95'}`}>
                {isLogged ? 'Logged' : 'Log'}
              </button>
            </div>
          )
        })}
      </div>
      <p className="mt-2 text-[12px] font-medium text-[#5c5542]">{line}</p>
      <p className="mt-0.5 text-[12px] leading-snug text-[#8a8474]">{verdict}</p>
    </div>
  )
}

// Edit today's meal plan (the four slots for this weekday). Swapping a slot writes
// profile.mealPlan[weekday], so each weekday's plan is editable.
function MealPlanModal({ profile, today, onClose, onSave }) {
  const wd = new Date(today + 'T00:00:00').getDay()
  const [plan, setPlan] = useState(() => ({ ...planFor(profile) }))
  const dayPlan = plan[wd] || {}
  const setSlot = (slot, mealId) => setPlan((p) => ({ ...p, [wd]: { ...(p[wd] || {}), [slot]: mealId } }))
  const options = (slot) => allMeals(profile).filter((m) => (m.slots || [m.category]).includes(slot))

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-3 sm:items-center fade-in" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl bg-[#f4f1ea] p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <h3 className="font-display text-2xl font-semibold text-[#23211c]">{WEEKDAY_LABEL[wd]}'s meals</h3>
            <p className="mt-1 text-[13px] text-[#8a8474]">Swap any slot. Macros are estimates — refine portions when you log.</p>
          </div>
          <button onClick={onClose} className="text-2xl leading-none text-[#a39c8d]">×</button>
        </div>

        <div className="mt-5 space-y-2.5">
          {SLOTS.map((slot) => (
            <div key={slot} className="rounded-2xl border border-[#e0d9c9] bg-[#fbf9f3] px-3.5 py-2.5">
              <p className="text-[11px] font-medium uppercase tracking-wide text-[#9a9482]">{SLOT_LABEL[slot]}</p>
              <select value={dayPlan[slot] || ''} onChange={(e) => setSlot(slot, e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#ddd5c5] bg-white px-2.5 py-1.5 text-[14px] text-[#23211c] outline-none focus:border-[#3d4a32]">
                <option value="">— none —</option>
                {options(slot).map((m) => <option key={m.id} value={m.id}>{m.name} (~{m.kcal} cal, {m.protein}g P)</option>)}
              </select>
            </div>
          ))}
        </div>

        <div className="mt-4 flex items-center gap-2">
          <button onClick={onClose} className="flex-1 rounded-full border border-[#d8d1c2] bg-white py-2.5 text-sm font-medium text-[#4a463c]">Cancel</button>
          <button onClick={() => onSave(plan)} className="flex-1 rounded-full bg-[#3d4a32] py-2.5 text-sm font-semibold text-[#f4f1e8] active:scale-95">Save</button>
        </div>
      </div>
    </div>,
    document.body
  )
}

// Editable weekly training schedule — map each weekday to a session. Lets Saturday's
// lower day move to Sunday, days swap, etc. Writes profile.weeklySchedule.
function ScheduleModal({ profile, onClose, onSave }) {
  const [sched, setSched] = useState(() => ({ ...scheduleFor(profile) }))
  const order = [1, 2, 3, 4, 5, 6, 0] // Mon..Sun
  const set = (wd, key) => setSched((s) => ({ ...s, [wd]: key }))
  const reset = () => setSched({ ...WEEKLY_SCHEDULE_DEFAULT })

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-3 sm:items-center fade-in" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl bg-[#f4f1ea] p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <h3 className="font-display text-2xl font-semibold text-[#23211c]">Weekly schedule</h3>
            <p className="mt-1 text-[13px] text-[#8a8474]">Set what each day is. Move a lower day to Sunday if two in a row is too much.</p>
          </div>
          <button onClick={onClose} className="text-2xl leading-none text-[#a39c8d]">×</button>
        </div>

        <div className="mt-5 space-y-2">
          {order.map((wd) => (
            <div key={wd} className="flex items-center justify-between gap-3 rounded-2xl border border-[#e0d9c9] bg-[#fbf9f3] px-3.5 py-2.5">
              <span className="w-10 shrink-0 text-[13px] font-semibold text-[#23211c]">{WEEKDAY_LABEL[wd]}</span>
              <select value={sched[wd]} onChange={(e) => set(wd, e.target.value)}
                className="min-w-0 flex-1 rounded-lg border border-[#ddd5c5] bg-white px-2.5 py-1.5 text-[14px] text-[#23211c] outline-none focus:border-[#3d4a32]">
                {SESSION_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
            </div>
          ))}
        </div>

        <div className="mt-4 flex items-center gap-2">
          <button onClick={reset} className="rounded-full px-3 py-2.5 text-[13px] font-medium text-[#8a8474]">Reset</button>
          <button onClick={onClose} className="flex-1 rounded-full border border-[#d8d1c2] bg-white py-2.5 text-sm font-medium text-[#4a463c]">Cancel</button>
          <button onClick={() => onSave(sched)} className="flex-1 rounded-full bg-[#3d4a32] py-2.5 text-sm font-semibold text-[#f4f1e8] active:scale-95">Save</button>
        </div>
      </div>
    </div>,
    document.body
  )
}

// Program command center — the primary surface for the 6-month program. Shows the
// current dated phase + program progress, the editable daily macro targets vs what's
// been logged, the scheduled workout, and the phase's body-comp / training progress.
// Landing primary action — start/resume today's rolling-PPL session (or a rest
// note). Mirrors the command center's CTA so the minimal landing needs nothing else.
function StartWorkoutCard({ trainCall, trainSession, trainedToday, onTrain }) {
  const resting = trainCall?.rest || trainSession?.dayType === 'rest'
  if (resting) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#dcd5c4] bg-[#fbf9f3] px-4 py-3.5">
        <span className="min-w-0">
          <span className="block text-[11px] uppercase tracking-[0.18em] text-[#9aa581]">Training</span>
          <span className="block font-display text-[18px] font-semibold leading-tight text-[#23211c]">Rest day</span>
          <span className="mt-0.5 block text-[12px] text-[#8a8474]">Recovery is part of the plan.</span>
        </span>
        <button onClick={onTrain} className="shrink-0 rounded-full border border-[#d8d1c2] bg-white px-3.5 py-1.5 text-[12px] font-semibold text-[#3d4a32] active:scale-95">Train anyway</button>
      </div>
    )
  }
  if (trainCall?.active) {
    return (
      <button onClick={onTrain} className="flex w-full items-center justify-between gap-3 rounded-2xl bg-[#3d4a32] px-4 py-3.5 text-left text-[#f4f1e8] active:scale-[0.99]">
        <span className="min-w-0">
          <span className="block text-[11px] uppercase tracking-[0.18em] text-[#c7cdb4]">In progress</span>
          <span className="block font-display text-[18px] font-semibold leading-tight">Resume workout</span>
          <span className="mt-0.5 block text-[12px] text-[#c7cdb4]">{trainCall.label} · pick up where you left off</span>
        </span>
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#4c5b3d] pulse-attention"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg></span>
      </button>
    )
  }
  if (trainedToday) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#cdd6bd] bg-[#eef0e6] px-4 py-3.5">
        <span className="min-w-0">
          <span className="block text-[11px] uppercase tracking-[0.18em] text-[#6b7355]">Logged today</span>
          <span className="block font-display text-[18px] font-semibold leading-tight text-[#23291f]">{trainCall.label} complete</span>
        </span>
        <button onClick={onTrain} className="shrink-0 rounded-full border border-[#b9c3a3] bg-white px-3.5 py-1.5 text-[12px] font-semibold text-[#3d4a32] active:scale-95">Train again</button>
      </div>
    )
  }
  return (
    <button onClick={onTrain} className="flex w-full items-center justify-between gap-3 rounded-2xl bg-[#3d4a32] px-4 py-3.5 text-left text-[#f4f1e8] active:scale-[0.99]">
      <span className="min-w-0">
        <span className="block text-[11px] uppercase tracking-[0.18em] text-[#c7cdb4]">Next in your rotation</span>
        <span className="block font-display text-[18px] font-semibold leading-tight">Start {trainCall?.label} workout</span>
        <span className="mt-0.5 block text-[12px] text-[#c7cdb4]">{trainSession?.exercises?.length || ''} moves · ~{trainCall?.estMin || (trainSession ? estimateSessionMinutes(trainSession) : '')} min</span>
      </span>
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#4c5b3d]"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg></span>
    </button>
  )
}

// Persistent bottom tab bar — the app's primary navigation so you never have to
// hunt for the main sections. Fixed to the bottom, thumb-reachable, on every view.
// Hidden automatically when a full-screen flow (workout, menu, recipes) covers it.
function BottomNav({ active, onHome, onTrain, onFood, onProgress, onMore }) {
  const tabs = [
    { key: 'home', label: 'Home', onTap: onHome, icon: (<><path d="m3 10.5 9-7.5 9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M9.5 21v-6h5v6" /></>) },
    { key: 'train', label: 'Train', onTap: onTrain, icon: (<path d="M6.5 6.5h11M6.5 17.5h11M4 9v6M20 9v6M8 10v4M16 10v4" />) },
    { key: 'food', label: 'Food', onTap: onFood, icon: (<><path d="M12 8c1.6-2.6 6-2.4 6 1.5 0 4.5-3.8 8.5-6 8.5s-6-4-6-8.5C6 5.6 10.4 5.4 12 8Z" /><path d="M12 8V4.5" /></>) },
    { key: 'progress', label: 'Progress', onTap: onProgress, icon: (<><path d="M3 3v18h18" /><path d="m7 14 4-4 3 3 5-6" /></>) },
    { key: 'more', label: 'More', onTap: onMore, icon: (<path d="M4 6h16M4 12h16M4 18h16" />) },
  ]
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-[#e0d9c9] bg-[#f6f3ea]/95 backdrop-blur-sm" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <div className="mx-auto grid max-w-xl grid-cols-5">
        {tabs.map((t) => {
          const on = active === t.key
          return (
            <button key={t.key} onClick={t.onTap} aria-label={t.label} aria-current={on ? 'page' : undefined}
              className={`flex flex-col items-center gap-[3px] py-2.5 transition-colors active:scale-95 ${on ? 'text-[#3d4a32]' : 'text-[#9a9482]'}`}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={on ? 2.4 : 1.9} strokeLinecap="round" strokeLinejoin="round">{t.icon}</svg>
              <span className={`text-[10px] tracking-wide ${on ? 'font-semibold' : 'font-medium'}`}>{t.label}</span>
            </button>
          )
        })}
      </div>
    </nav>
  )
}

function ProgramCenter({ state, profile, today, trainSession, trainCall, trainedToday, onTrain, onArea, onEditTargets, onEditSchedule, onCardio, onMobility }) {
  const day = state.days?.[today] || {}
  const pph = programPhase(profile, today)
  const prog = programProgress(profile, today)
  const pp = phaseProgress(profile, today)
  const win = programWindow(profile)
  const mt = macroTargets(state)
  const dt = dayTotals(day)
  const stepTarget = profile.stepTarget || 10000
  const stepsIn = stepsHit(day, stepTarget)
  const resting = trainCall?.rest || trainSession?.dayType === 'rest'

  const fmtD = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const kcalLeft = Math.max(0, mt.kcal - Math.round(dt.kcal))
  const macros = [
    { k: 'Calories', now: Math.round(dt.kcal), tgt: mt.kcal, unit: '', over: dt.kcal > mt.kcal + 80, rem: `${kcalLeft} left` },
    { k: 'Protein', now: Math.round(dt.protein), tgt: mt.protein, unit: 'g', floor: true },
    { k: 'Fat', now: Math.round(dt.fat), tgt: mt.fat, unit: 'g', band: `${mt.fatMin}–${mt.fatMax}` },
    { k: 'Carbs', now: Math.round(dt.carbs), tgt: mt.carbs, unit: 'g' },
    { k: 'Fiber', now: Math.round(dt.fiber), tgt: mt.fiberMin, unit: 'g', band: `${mt.fiberMin}–${mt.fiberMax}`, floor: true },
  ]

  // Today's plan — the next session in the rolling Push/Pull/Legs rotation (or a
  // recovery day once the week's four are in), plus steps, water and sleep, so the
  // overview answers "what do I do today" without leaving the dashboard.
  const waterTarget = profile.waterTarget || 8
  const water = day.water || 0
  const sleepMin = day.sleep?.minutes
  const todayRows = []
  // The lift itself is the prominent Start/Resume button above; the list below is the
  // rest of the day. On a recovery day (week's four are in) the list leads with it.
  if (resting) {
    todayRows.push({ key: 'train', label: 'Recovery day', sub: "Rotation's four are in — walk, mobility, recover", done: trainedToday, onTap: onMobility })
    todayRows.push({ key: 'mob', label: 'Mobility ~10 min', sub: 'Hips, ankles, t-spine, shoulders', done: false, onTap: onMobility })
  }
  // Gym-machine Zone-2 cardio replaces the old 10k-steps goal (Quincy: no more
  // step-friendly commute). Tracks weekly minutes vs the ramp target; tap to log.
  const cardioWk = cardioMinutesInWindow(state.days || {}, today, 7)
  const cardioTgt = rampTargetMin(state, today)
  const cardioMin = Number(day.cardio?.minutes) || 0
  const cardioToday = !!(day.cardio?.done || cardioMin > 0)
  todayRows.push({ key: 'cardio', label: cardioToday ? `Cardio ${cardioMin} min` : 'Zone 2 cardio', sub: `${cardioWk}/${cardioTgt} min this week${cardioToday ? '' : ' — log a session'}`, done: cardioToday, onTap: onCardio })
  todayRows.push({ key: 'water', label: `Water ${water}/${waterTarget}`, sub: water >= waterTarget ? 'Hydrated' : 'glasses', done: water >= waterTarget, onTap: () => onArea('water') })
  if (sleepMin) todayRows.push({ key: 'sleep', label: `Sleep ${Math.floor(sleepMin / 60)}h ${sleepMin % 60}m`, sub: 'Last night', done: sleepMin >= (profile.sleepTargetHours || 7) * 60 })

  // Progress since the program began.
  const base = win.start
  const lastOf = (log) => (log && log.length ? [...log].sort((a, b) => a.date.localeCompare(b.date)) : [])
  const baseOf = (arr) => arr.find((e) => e.date >= base) || arr[0] || null
  const bf = lastOf(state.bodyFatLog); const bfNow = bf.at(-1); const bfBase = baseOf(bf)
  const wl = lastOf(state.weightLog); const wNow = wl.at(-1); const wBase = baseOf(wl)
  const bfDelta = bfNow && bfBase ? Math.round((bfNow.pct - bfBase.pct) * 10) / 10 : null
  const wDelta = wNow && wBase ? Math.round((wNow.kg - wBase.kg) * 10) / 10 : null
  const monday = mondayIsoLocal(today)
  let sessWk = 0
  for (const [d, v] of Object.entries(state.days || {})) { if (d >= monday && d <= today && v.workout?.did) sessWk++ }

  const delta = (v, unit, goodDown) => {
    if (v == null) return { txt: '—', cls: 'text-[#8a8474]' }
    if (v === 0) return { txt: `±0${unit}`, cls: 'text-[#8a8474]' }
    const good = goodDown ? v < 0 : v > 0
    return { txt: `${v > 0 ? '+' : ''}${v}${unit}`, cls: good ? 'text-[#3d4a32]' : 'text-[#a8842a]' }
  }
  const bfD = delta(bfDelta, '%', true)
  const wD = delta(wDelta, 'kg', true)
  const tiles = [
    { k: 'Phase', v: `${pph.n}/6`, sub: pph.pre ? 'not started' : `day ${pp.day}/${pp.len}` },
    { k: 'Body fat', v: bfNow ? `${bfNow.pct}%` : '—', sub: bfD.txt, subCls: bfD.cls },
    { k: 'Weight', v: wNow ? `${wNow.kg}kg` : '—', sub: wD.txt, subCls: wD.cls },
    { k: 'This week', v: `${sessWk}/4`, sub: sessWk >= 4 ? 'on target' : 'sessions', subCls: sessWk >= 4 ? 'text-[#3d4a32]' : 'text-[#8a8474]' },
  ]

  return (
    <section className="mt-3 overflow-hidden rounded-[28px] border border-[#dcd5c4] bg-[#fbf9f3]">
      <div className="border-b border-[#ece5d7] bg-[#eef0e6] px-5 py-3">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-[#6b7355]">Phase {pph.n} · {pph.tag}</p>
            <p className="font-display text-[17px] font-semibold text-[#23291f]">{pph.pre ? `Starts in ${pph.startsIn} day${pph.startsIn === 1 ? '' : 's'}` : pph.line}</p>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-[11px] uppercase tracking-wide text-[#9aa581]">{pph.pre ? 'Prep' : `Wk ${prog.weekIndex}`}</p>
            <p className="font-display text-[20px] font-semibold leading-none text-[#3d4a32]">{prog.pct}%</p>
          </div>
        </div>
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-[#dde0d2]">
          <div className="h-full rounded-full bg-[#7d8a5f]" style={{ width: `${prog.pct}%` }} />
        </div>
        <p className="mt-1.5 text-[11px] text-[#8a8474]">{fmtD(pph.start)} – {fmtD(pph.end)} · {prog.started ? `day ${prog.dayIndex} of ${prog.totalDays}` : `program ${fmtD(win.start)} – ${fmtD(win.end)}`}</p>
      </div>

      <div className="px-5 py-4">
        {/* Prominent primary action: start the next rolling-PPL session, or resume an
            in-progress one. The rotation only advances when a workout is completed. */}
        {!resting && (
          trainCall?.active ? (
            <button onClick={onTrain} className="mb-4 flex w-full items-center justify-between gap-3 rounded-2xl bg-[#3d4a32] px-4 py-3.5 text-left text-[#f4f1e8] active:scale-[0.99]">
              <span className="min-w-0">
                <span className="block text-[11px] uppercase tracking-[0.18em] text-[#c7cdb4]">In progress</span>
                <span className="block font-display text-[18px] font-semibold leading-tight">Resume workout</span>
                <span className="mt-0.5 block text-[12px] text-[#c7cdb4]">{trainCall.label} · pick up where you left off</span>
              </span>
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#4c5b3d] pulse-attention"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg></span>
            </button>
          ) : trainedToday ? (
            <div className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-[#cdd6bd] bg-[#eef0e6] px-4 py-3">
              <span className="min-w-0">
                <span className="block text-[11px] uppercase tracking-[0.18em] text-[#6b7355]">Logged today</span>
                <span className="block font-display text-[16px] font-semibold leading-tight text-[#23291f]">{trainCall.label} complete</span>
              </span>
              <button onClick={onTrain} className="shrink-0 rounded-full border border-[#b9c3a3] px-3.5 py-1.5 text-[12px] font-semibold text-[#3d4a32] active:scale-95">Train again</button>
            </div>
          ) : (
            <button onClick={onTrain} className="mb-4 flex w-full items-center justify-between gap-3 rounded-2xl bg-[#3d4a32] px-4 py-3.5 text-left text-[#f4f1e8] active:scale-[0.99]">
              <span className="min-w-0">
                <span className="block text-[11px] uppercase tracking-[0.18em] text-[#c7cdb4]">Next in your rotation</span>
                <span className="block font-display text-[18px] font-semibold leading-tight">Start {trainCall.label} workout</span>
                <span className="mt-0.5 block text-[12px] text-[#c7cdb4]">{trainSession?.exercises?.length || ''} moves · ~{trainCall?.estMin || (trainSession ? estimateSessionMinutes(trainSession) : '')} min</span>
              </span>
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#4c5b3d]"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg></span>
            </button>
          )
        )}
        <div className="flex items-center justify-between">
          <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#a39c8d]">Today's targets</p>
          <button onClick={onEditTargets} className="text-[11px] font-medium text-[#3d4a32] active:opacity-70">Edit</button>
        </div>
        <div className="mt-2 space-y-2">
          {macros.map((m) => {
            const pct = m.tgt > 0 ? Math.min(100, Math.round((m.now / m.tgt) * 100)) : 0
            const over = m.over
            const hit = m.floor ? m.now >= m.tgt : (m.now >= m.tgt * 0.9 && !over)
            return (
              <button key={m.k} onClick={() => onArea('diet')} className="block w-full text-left active:opacity-70">
                <div className="flex items-baseline justify-between">
                  <span className="text-[13px] font-medium text-[#23211c]">{m.k}</span>
                  <span className={`text-[12px] tabular-nums ${over ? 'text-[#a8842a]' : hit ? 'text-[#3d4a32]' : 'text-[#8a8474]'}`}>{m.now}/{m.tgt}{m.unit}{m.rem ? ` · ${m.rem}` : ''}{m.band ? ` (${m.band})` : ''}</span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#ece5d7]">
                  <div className={`h-full rounded-full ${over ? 'bg-[#c58a2a]' : 'bg-[#7d8a5f]'}`} style={{ width: `${pct}%` }} />
                </div>
              </button>
            )
          })}
        </div>

        <div className="mt-4 flex items-center justify-between">
          <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#a39c8d]">Today</p>
          <span className="text-[11px] font-medium text-[#9aa581]">Rolling PPL · 4×/wk</span>
        </div>
        <div className="mt-1 divide-y divide-[#ece5d7]">
          {todayRows.map((t) => (
            <button key={t.key} onClick={t.onTap || undefined} disabled={!t.onTap}
              className={`flex w-full items-center gap-3 py-2.5 text-left ${t.onTap ? 'active:opacity-70' : ''}`}>
              <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full border ${t.done ? 'border-[#3d4a32] bg-[#3d4a32]' : 'border-[#cfc7b5]'}`}>
                {t.done && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#f4f1e8" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-medium text-[#23211c]">{t.label}</span>
                <span className="block text-[12px] text-[#8a8474]">{t.sub}</span>
              </span>
              {t.onTap && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#b7b0a0" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d="m9 18 6-6-6-6" /></svg>}
            </button>
          ))}
        </div>

        <p className="mt-4 text-[10px] font-semibold uppercase tracking-[0.18em] text-[#a39c8d]">Progress</p>
        <div className="mt-2 grid grid-cols-4 gap-2">
          {tiles.map((tl) => (
            <div key={tl.k} className="rounded-2xl border border-[#ece5d7] bg-white/50 px-2 py-2.5 text-center">
              <p className="text-[9px] font-medium uppercase tracking-wide text-[#a39c8d]">{tl.k}</p>
              <p className="mt-1 font-display text-[17px] font-semibold leading-none text-[#23291f] tabular-nums">{tl.v}</p>
              <p className={`mt-1 text-[10px] tabular-nums ${tl.subCls || 'text-[#8a8474]'}`}>{tl.sub}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

// Monday (local) of the week containing an ISO date, as ISO — no UTC drift.
function mondayIsoLocal(iso) {
  const d = new Date(iso + 'T00:00:00')
  const dow = (d.getDay() + 6) % 7
  d.setDate(d.getDate() - dow)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// Phase 2 rigid daily meal plan — fixed slots at fixed times, each with a protein +
// calorie target, a suggested protein source from what's stocked at today's
// location, and how much protein has actually landed in that meal so far. The plan
// you follow; logging still happens in the food view.
function MealPlanCard({ state, today, onOpenFood }) {
  const plan = phase2MealPlan(state, today)
  if (!plan?.length) return null
  const totalP = plan.reduce((n, m) => n + m.proteinTarget, 0)
  return (
    <div className="mt-3 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-4">
      <div className="flex items-baseline justify-between">
        <h3 className="font-display text-[17px] font-semibold text-[#23211c]">Today's meal plan</h3>
        <span className="text-[11px] uppercase tracking-[0.16em] text-[#9a9482]">{totalP}g protein · 5 meals</span>
      </div>
      <div className="mt-2 flex flex-col divide-y divide-[#ece5d7]">
        {plan.map((m) => (
          <div key={m.slot} className="flex items-start gap-3 py-2.5">
            <span className="w-16 shrink-0 pt-0.5 text-[12px] font-medium tabular-nums text-[#9a9482]">{m.time}</span>
            <span className={`mt-1 h-4 w-4 shrink-0 rounded-full border ${m.met ? 'border-[#3d4a32] bg-[#3d4a32]' : 'border-[#cfc7b5]'}`} />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className="text-[14px] font-medium text-[#23211c]">{m.label}</span>
                <span className={`shrink-0 text-[12px] tabular-nums ${m.met ? 'text-[#3d4a32]' : 'text-[#8a8474]'}`}>{m.logged}/{m.proteinTarget}g P{m.kcalTarget ? ` · ~${m.kcalTarget}` : ''}</span>
              </span>
              <span className="mt-0.5 block text-[12px] leading-snug text-[#8a8474]">
                {m.suggestion ? `${m.suggestion.name} (${Math.round(m.suggestion.protein)}g) — ${m.note}` : m.note}
              </span>
            </span>
          </div>
        ))}
      </div>
      <button onClick={onOpenFood} className="mt-3 text-[12px] font-medium text-[#3d4a32] active:opacity-70">Log a meal →</button>
    </div>
  )
}

// Standalone supplements card — grouped by the meal each supp rides on. Taken
// with a meal, so the "with breakfast" stack lights up once you've eaten today and
// magnesium lights up at night. Tap a row to mark it taken; tap again to undo.
function SuppsCard({ state, today, onToggle, onManage }) {
  const groups = suppGroupsForDay(today, state)
  if (!groups.length) return null
  const day = state.days?.[today] || {}
  const ate = (day.food || []).length > 0
  const hour = new Date().getHours()
  const total = groups.reduce((n, g) => n + g.supps.length, 0)
  const taken = groups.reduce((n, g) => n + g.supps.filter((s) => s.done).length, 0)
  return (
    <div className="mt-3 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-4">
      <div className="flex items-center justify-between">
        <h3 className="font-display text-[17px] font-semibold text-[#23211c]">Supplements</h3>
        <span className="text-[12px] text-[#9a9482]">{total && taken === total ? 'All taken' : `${taken}/${total} today`}</span>
      </div>
      <div className="mt-2 space-y-2.5">
        {groups.map((g) => {
          const pending = g.supps.some((s) => !s.done)
          const cueNow = pending && (g.meal === 'bedtime' ? hour >= 21 : ate)
          return (
            <div key={g.meal} className={`rounded-2xl border p-3 ${cueNow ? 'border-[#e7d4b6] bg-[#f7ecd6]' : 'border-[#ece5d7] bg-white/50'}`}>
              <div className="flex items-center justify-between px-0.5">
                <p className={`text-[11px] font-medium uppercase tracking-wider ${cueNow ? 'text-[#8a5a1e]' : 'text-[#a39c8d]'}`}>{g.label}</p>
                {cueNow && <span className="rounded-full bg-[#8a5a1e] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#f7ecd6]">Take now</span>}
              </div>
              <div className="mt-1 divide-y divide-[#ece5d7]">
                {g.supps.map((s) => (
                  <button key={s.id} onClick={() => onToggle(g.slot, s.id)} className="flex w-full items-center gap-3 py-2 text-left active:opacity-70">
                    <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border ${s.done ? 'border-[#3d4a32] bg-[#3d4a32]' : 'border-[#cfc7b5]'}`}>
                      {s.done && <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#f4f1e8" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>}
                    </span>
                    <span className={`min-w-0 flex-1 truncate text-[14px] ${s.done ? 'text-[#b09a7a] line-through' : 'text-[#23211c]'}`}>{s.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )
        })}
      </div>
      {onManage && <button onClick={onManage} className="mt-3 text-[12px] font-medium text-[#3d4a32] active:opacity-70">Manage supplements</button>}
    </div>
  )
}

function SuppsModal({ profile, onClose, onSave }) {
  const [enabled, setEnabled] = useState(() => new Set(profile.supps?.enabled || DEFAULT_SUPPS))
  const [custom, setCustom] = useState(() => [...(profile.supps?.custom || [])])
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [slot, setSlot] = useState('am')
  const [withFood, setWithFood] = useState(true)

  const list = [...SUPPLEMENTS, ...custom]
  const toggle = (id) => setEnabled((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  const removeCustom = (id) => { setCustom((c) => c.filter((x) => x.id !== id)); setEnabled((s) => { const n = new Set(s); n.delete(id); return n }) }
  const addCustom = () => {
    const nm = name.trim()
    if (!nm) return
    const id = 'supp_' + nm.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') + '_' + Date.now().toString(36)
    const supp = { id, name: nm, slot, withFood, custom: true,
      instruction: `${nm} — ${slot === 'am' ? 'morning' : 'evening'}${withFood ? ', with food' : ''}.` }
    setCustom((c) => [...c, supp]); setEnabled((s) => new Set(s).add(id))
    setName(''); setSlot('am'); setWithFood(true); setAdding(false)
  }

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-3 sm:items-center fade-in" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl bg-[#f4f1ea] p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <h3 className="font-display text-2xl font-semibold text-[#23211c]">Your supplements</h3>
            <p className="mt-1 text-[13px] text-[#8a8474]">What's in your stack. Morning ones go with breakfast; evening ones before bed.</p>
          </div>
          <button onClick={onClose} className="text-2xl leading-none text-[#a39c8d]">×</button>
        </div>

        <p className="mt-5 text-[11px] uppercase tracking-[0.18em] text-[#a39c8d]">Morning</p>
        <div className="divide-y divide-[#ece6da]">
          {list.filter((s) => s.slot !== 'pm').map((s) => <SuppRow key={s.id} s={s} on={enabled.has(s.id)} onToggle={toggle} onRemove={removeCustom} />)}
        </div>
        <p className="mt-5 text-[11px] uppercase tracking-[0.18em] text-[#a39c8d]">Evening</p>
        <div className="divide-y divide-[#ece6da]">
          {list.filter((s) => s.slot === 'pm').length
            ? list.filter((s) => s.slot === 'pm').map((s) => <SuppRow key={s.id} s={s} on={enabled.has(s.id)} onToggle={toggle} onRemove={removeCustom} />)
            : <p className="py-2.5 text-[13px] text-[#8a8474]">Nothing in the evening yet.</p>}
        </div>

        {adding ? (
          <div className="mt-4 space-y-2 rounded-2xl border border-[#e0d9c9] bg-[#fbf9f3] p-3">
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Supplement name"
              className="w-full rounded-lg border border-[#ddd5c5] bg-white px-2.5 py-1.5 text-sm outline-none focus:border-[#3d4a32]" />
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip small on={slot === 'am'} onClick={() => setSlot('am')}>Morning</Chip>
              <Chip small on={slot === 'pm'} onClick={() => setSlot('pm')}>Evening</Chip>
              <Chip small on={withFood} onClick={() => setWithFood((v) => !v)}>With food</Chip>
            </div>
            <div className="flex items-center gap-2 pt-1">
              <button disabled={!name.trim()} onClick={addCustom} className="rounded-full bg-[#3d4a32] px-4 py-1.5 text-[13px] font-semibold text-[#f4f1e8] disabled:opacity-40">Add</button>
              <button onClick={() => { setAdding(false); setName('') }} className="px-2 py-1.5 text-[13px] text-[#8a8474]">Cancel</button>
            </div>
          </div>
        ) : (
          <button onClick={() => setAdding(true)} className="mt-4 text-[13px] font-medium text-[#3d4a32]">+ Add a supplement</button>
        )}

        <div className="mt-5 flex gap-2">
          <button onClick={onClose} className="flex-1 rounded-full border border-[#d8d1c2] bg-white py-2.5 text-sm font-medium text-[#4a463c]">Cancel</button>
          <button onClick={() => onSave({ enabled: [...enabled], custom })} className="flex-1 rounded-full bg-[#3d4a32] py-2.5 text-sm font-semibold text-[#f4f1e8] active:scale-95">Save</button>
        </div>
      </div>
    </div>,
    document.body
  )
}

// Coach's review — a full-screen standing report built from all local data:
// where the body-fat goal is, whether the pace is right (health-aware), what's
// been earned, where it's slipping, and how to pace from here. Pure read; every
// number comes from buildReview so the review never disagrees with the rings.
/* ---------- daily share card: an Instagram-ready summary of the day ----------
 * Two full-screen "slides" you screenshot: a plain-language story anyone gets,
 * and a stats slide for the fitness crowd. Dark + branded so a series looks
 * consistent. All derived from data already on the device — nothing uploaded.
 * -------------------------------------------------------------------------- */
function ShareCard({ state, today, profile, onClose }) {
  const [slide, setSlide] = useState(0)
  const [closing, setClosing] = useState(false)
  const leave = () => { if (closing) return; setClosing(true); setTimeout(onClose, 220) }
  useEffect(() => {
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])

  const R = buildReview(state, today)
  const bf = R.bodyFat, day = state.days?.[today] || {}
  const totals = dayTotals(day)
  const trained = day.workout?.session?.status === 'done'
  const trainLabel = day.workout?.type || day.workout?.session?.label
  const stepsDone = stepsHit(day, profile.stepTarget || 10000) || day.stepsDone
  const sleep = sleepScore(state, today, profile)
  const goals = strengthGoalsFor(state, today)
  const pull = goals.find((g) => g.id === 'pull_up')
  const wl = [...(state.weightLog || [])].sort((a, b) => a.date.localeCompare(b.date))

  // Plain-language "what I did today"
  const did = []
  if (trained) did.push(trainLabel ? `Trained · ${trainLabel}` : 'Trained')
  if (stepsDone) did.push('Walked my 10k')
  if (day.dietClosed) did.push('Ate on plan')
  else if (totals.protein >= (profile.proteinTarget || PROTEIN_TARGET_DEFAULT) * 0.7) did.push(`${Math.round(totals.protein)}g protein`)
  if (sleep != null && sleep >= 7) did.push('Slept well')
  if (day.routines?.skincareAM || day.routines?.skincarePM) did.push('Skin dialled')

  return createPortal(
    <div className={`fixed inset-0 z-50 flex flex-col overflow-hidden overscroll-none bg-[#1a2016] ${closing ? 'sk-takeover-out' : 'sk-takeover-in'}`}>
      <div className="flex shrink-0 items-center justify-between px-5 pt-5">
        <div className="flex gap-1.5">
          {[0, 1].map((n) => (
            <button key={n} onClick={() => setSlide(n)} aria-label={`Slide ${n + 1}`}
              className={`h-1.5 rounded-full transition-all ${slide === n ? 'w-6 bg-[#f4f1e8]' : 'w-1.5 bg-[#4a5238]'}`} />
          ))}
        </div>
        <button onClick={leave} className="rounded-full px-3 py-1.5 text-[13px] font-medium text-[#9aa581]">Close</button>
      </div>

      <div className="relative mx-auto flex w-full min-h-0 max-w-md flex-1 flex-col">
        {slide === 0 ? <ShareStory bf={bf} R={R} wl={wl} did={did} /> : <ShareStats bf={bf} R={R} totals={totals} sleep={sleep} pull={pull} profile={profile} day={day} stepsDone={stepsDone} />}
        {/* edge taps to flip slides */}
        <div onClick={() => setSlide(0)} className="absolute inset-y-0 left-0 z-10 w-[22%]" aria-label="Story" />
        <div onClick={() => setSlide(1)} className="absolute inset-y-0 right-0 z-10 w-[22%]" aria-label="Stats" />
      </div>

      <div className="shrink-0 px-6 pb-7 pt-2 text-center">
        <p className="text-[11px] text-[#6f7857]">Screenshot to post{slide === 0 ? ' · tap right for the stats slide' : ' · tap left for the story'}</p>
      </div>
    </div>,
    document.body,
  )
}

// Slide 1 — the human story: big weight, the drop, a trend line, plain wins.
function ShareStory({ bf, R, wl, did }) {
  const lost = bf.weightLost
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-center px-8 fade-in">
      <div className="flex items-baseline justify-between">
        <span className="font-display text-[18px] font-semibold tracking-tight text-[#f4f1e8]">localfit</span>
        <span className="text-[11px] uppercase tracking-[0.2em] text-[#9aa581]">Day {R.daysTracked}</span>
      </div>

      {bf.weightNow != null ? (
        <div className="mt-8">
          <p className="text-[12px] uppercase tracking-[0.22em] text-[#9aa581]">Where I'm at</p>
          <p className="font-display mt-2 text-[64px] font-semibold leading-none text-[#f4f1e8]">{bf.weightNow}<span className="text-[26px] text-[#9aa581]"> kg</span></p>
          {lost != null && lost > 0 && (
            <p className="mt-3 text-[17px] text-[#dfe6cf]">Down <span className="font-semibold text-[#f4f1e8]">{lost} kg</span> since I started.</p>
          )}
          {wl.length >= 3 && <MiniSpark values={wl.map((e) => e.kg)} />}
        </div>
      ) : (
        <div className="mt-8">
          <p className="font-display text-[40px] font-semibold leading-tight text-[#f4f1e8]">Day {R.daysTracked} of the work.</p>
        </div>
      )}

      {did.length > 0 && (
        <div className="mt-9">
          <p className="text-[12px] uppercase tracking-[0.22em] text-[#9aa581]">Today I</p>
          <div className="mt-3 flex flex-col gap-2">
            {did.map((d, i) => (
              <div key={i} className="flex items-center gap-2.5">
                <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[#3d4a32]">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#f4f1e8" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                </span>
                <span className="text-[16px] text-[#eef0e6]">{d}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {R.momentum.streak >= 2 && (
        <p className="mt-9 text-[15px] leading-relaxed text-[#9aa581]">
          <span className="font-semibold text-[#dfe6cf]">{R.momentum.streak} days</span> in a row of doing the little things right.
        </p>
      )}
    </div>
  )
}

// Slide 2 — the stats slide for the fitness crowd.
function ShareStats({ bf, R, totals, sleep, pull, profile, day, stepsDone }) {
  const loss = R.pacing.lossPerWk
  const tiles = [
    bf.has && { k: 'Body fat', v: `${bf.now}%`, s: `${bf.target}% goal` },
    loss != null && { k: 'Weekly rate', v: `${loss.toFixed(2)}`, s: 'kg / week' },
    { k: 'Protein', v: `${Math.round(totals.protein)}g`, s: `${profile.proteinTarget || PROTEIN_TARGET_DEFAULT}g target` },
    totals.kcal > 0 && { k: 'Calories', v: `${totals.kcal}`, s: 'today' },
    sleep != null && { k: 'Sleep', v: `${sleep}/10`, s: 'last night' },
    { k: 'Steps', v: stepsDone ? '10k+' : '—', s: 'daily floor' },
    pull && pull.current > 0 && { k: 'Pull-ups', v: `${pull.current}`, s: `${pull.target} goal` },
    bf.weightLost != null && bf.weightLost !== 0 && { k: 'Total lost', v: `${bf.weightLost}kg`, s: `${R.daysTracked} days` },
  ].filter(Boolean).slice(0, 6)
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-center px-8 fade-in">
      <div className="flex items-baseline justify-between">
        <span className="font-display text-[18px] font-semibold tracking-tight text-[#f4f1e8]">localfit</span>
        <span className="text-[11px] uppercase tracking-[0.2em] text-[#9aa581]">The numbers</span>
      </div>
      <div className="mt-7 grid grid-cols-2 gap-3">
        {tiles.map((t) => (
          <div key={t.k} className="rounded-2xl border border-[#3a4230] bg-[#232a1c] px-4 py-4">
            <p className="text-[11px] uppercase tracking-[0.14em] text-[#9aa581]">{t.k}</p>
            <p className="font-display mt-1.5 text-[30px] font-semibold leading-none text-[#f4f1e8]">{t.v}</p>
            <p className="mt-1 text-[11px] text-[#7d8a5f]">{t.s}</p>
          </div>
        ))}
      </div>
      <p className="mt-6 text-[12px] leading-relaxed text-[#7d8a5f]">Cutting body fat while holding strength — tracked on localfit, no wearable.</p>
    </div>
  )
}

// A tiny inline weight sparkline for the story slide.
function MiniSpark({ values }) {
  const n = values.length
  const min = Math.min(...values), max = Math.max(...values)
  const span = max - min || 1
  const w = 260, h = 44
  const pts = values.map((v, i) => `${(i / (n - 1)) * w},${h - ((v - min) / span) * h}`).join(' ')
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" height="44" className="mt-5 overflow-visible" preserveAspectRatio="none">
      <polyline points={pts} fill="none" stroke="#9aa581" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={w} cy={h - ((values[n - 1] - min) / span) * h} r="3.5" fill="#f4f1e8" />
    </svg>
  )
}

/* ---------- progress photos + before/after collage --------------------------
 * You shoot in the native camera; here you SELECT today's shot and the app keeps
 * a compressed copy in IndexedDB (never localStorage, never uploaded). Your
 * originals stay in Photos — these are working copies for the timeline and the
 * before/after the app stitches for the reveal.
 * -------------------------------------------------------------------------- */
// One labelled rule in the photo guide.
function PhotoRule({ label, children }) {
  return (
    <div className="flex gap-2.5">
      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#3d4a32]" />
      <p><span className="font-semibold text-[#23211c]">{label}.</span> {children}</p>
    </div>
  )
}

function ProgressPhotos({ state, today, onClose }) {
  const [photos, setPhotos] = useState(null) // null = loading; [] = none
  const [pose, setPose] = useState('front')
  const [showGuide, setShowGuide] = useState(true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [viewing, setViewing] = useState(null) // {id,date,pose,url}
  const [collage, setCollage] = useState(null) // dataURL
  const [making, setMaking] = useState(false)
  const fileRef = useRef(null)
  const urls = useRef([]) // object URLs to revoke on unmount

  const load = useCallback(async () => {
    try {
      const rows = await allPhotos()
      urls.current.forEach((u) => URL.revokeObjectURL(u))
      urls.current = []
      const withUrls = rows.map((r) => { const url = URL.createObjectURL(r.blob); urls.current.push(url); return { ...r, url } })
      setPhotos(withUrls)
    } catch (e) { setErr('Photos need on-device storage, which this browser is blocking. Try the installed app.'); setPhotos([]) }
  }, [])
  useEffect(() => { load(); return () => urls.current.forEach((u) => URL.revokeObjectURL(u)) }, [load])

  useEffect(() => {
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])

  const onPick = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = '' // allow re-picking the same file
    if (!file) return
    setBusy(true); setErr(null)
    try {
      const { blob, w, h } = await compressImage(file)
      await putPhoto(today, pose, blob, { w, h })
      await load()
    } catch (e2) { setErr("Couldn't save that photo — try a different one.") }
    setBusy(false)
  }

  const removeOne = async (id) => { await deletePhoto(id); setViewing(null); await load() }

  const byPose = {}
  POSES.forEach((p) => { byPose[p.id] = [] })
  ;(photos || []).forEach((ph) => { (byPose[ph.pose] || (byPose[ph.pose] = [])).push(ph) })
  const poseShots = byPose[pose] || []
  const poseLabel = POSES.find((p) => p.id === pose)?.label || 'Front'
  const todayHasPose = poseShots.some((s) => s.date === today)

  const makeCollage = async () => {
    if (poseShots.length < 2) return
    setMaking(true)
    try {
      const url = await buildProgressCollage(poseShots[0], poseShots[poseShots.length - 1], state, poseLabel)
      setCollage(url)
    } catch (e) { setErr("Couldn't build the collage.") }
    setMaking(false)
  }

  const lastDate = photos && photos.length ? photos[photos.length - 1].date : null
  const daysSince = lastDate ? Math.round((new Date(today + 'T00:00:00') - new Date(lastDate + 'T00:00:00')) / 86400000) : null
  const due = photos && (photos.length === 0 || daysSince >= 7)

  return createPortal(
    <div className="fixed inset-0 z-50 overflow-y-auto overscroll-none bg-[#f1ede4] sk-takeover-in">
      <input ref={fileRef} type="file" accept="image/*" onChange={onPick} className="hidden" />
      <div className="mx-auto max-w-xl px-5 pb-16 pt-6">
        <button onClick={onClose} className="mb-4 inline-flex items-center gap-1 text-sm font-medium text-[#6f6a5d]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>Back
        </button>
        <h1 className="font-display text-[24px] font-semibold text-[#23211c]">Progress photos</h1>
        <p className="mt-1 text-[13px] leading-snug text-[#8a8474]">Three angles a week — front, side, back — shot the same way each time. Kept only on this phone; your originals stay in Photos.</p>

        {err && <p className="mt-4 rounded-xl border border-[#e0b4b4] bg-[#f7dede] px-3 py-2 text-[12px] text-[#8a2e2e]">{err}</p>}

        {/* How to take them — the whole game is consistency */}
        <div className="mt-4 overflow-hidden rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3]">
          <button onClick={() => setShowGuide((v) => !v)} className="flex w-full items-center justify-between px-4 py-3 text-left">
            <span className="text-[13px] font-semibold text-[#23211c]">How to take them</span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#9a9482" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`transition ${showGuide ? 'rotate-180' : ''}`}><path d="m6 9 6 6 6-6" /></svg>
          </button>
          {showGuide && (
            <div className="space-y-3 px-4 pb-4 pt-0.5 text-[13px] leading-snug text-[#4a463c]">
              <PhotoRule label="Same everything">Same spot and wall, same natural light, same time — morning, before eating or drinking, is the most consistent. Consistency is what makes the change obvious.</PhotoRule>
              <PhotoRule label="Full body in frame">Phone upright, propped at hip-to-chest height about 2 metres away. Frame from just above your head to below your knees so your thighs are in shot. Use the 3-second timer.</PhotoRule>
              <PhotoRule label="Shorts, relaxed">Topless, same shorts each time. Stand relaxed and natural — don't flex or suck in. The honest, relaxed shot is where the real change shows.</PhotoRule>
              <PhotoRule label="Three angles, every time">
                <span className="font-semibold text-[#3d4a32]">Front</span> — arms slightly off your sides so waist and arms show (chest, belly, arms). <span className="font-semibold text-[#3d4a32]">Side</span> — turn 90°, arms relaxed; this profile is where belly fat reads most dramatically. <span className="font-semibold text-[#3d4a32]">Back</span> — lower back and overall leanness.
              </PhotoRule>
              <PhotoRule label="Lock the pose">Mark your feet on the floor (or line up with a tile) so you stand in the exact same place and pose each week.</PhotoRule>
            </div>
          )}
        </div>

        {due && !err && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-[#cdd4bb] bg-[#eef0e6] px-3 py-2.5 text-[12px] text-[#3d4a32]">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></svg>
            <span>{photos.length === 0 ? 'No photos yet — add your day-one set (front, side, back) to start.' : `It's been ${daysSince} days — time for this week's set.`}</span>
          </div>
        )}

        {/* angle selector */}
        <div className="mt-4 flex gap-1.5 rounded-full bg-[#e7e1d4] p-1">
          {POSES.map((p) => {
            const has = (byPose[p.id] || []).length
            return (
              <button key={p.id} onClick={() => setPose(p.id)}
                className={`flex-1 rounded-full px-3 py-2 text-[13px] font-semibold transition ${pose === p.id ? 'bg-[#3d4a32] text-[#f4f1e8]' : 'text-[#6b6857]'}`}>
                {p.label}{has ? <span className={`ml-1 text-[11px] ${pose === p.id ? 'text-[#9aa581]' : 'text-[#a39c8d]'}`}>{has}</span> : ''}
              </button>
            )
          })}
        </div>

        <button onClick={() => fileRef.current?.click()} disabled={busy}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-full bg-[#3d4a32] px-6 py-3.5 text-[15px] font-semibold text-[#f4f1e8] active:scale-[0.99] disabled:opacity-50">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-5-5L5 21" /></svg>
          {busy ? 'Saving…' : `${todayHasPose ? 'Replace' : 'Add'} today's ${poseLabel.toLowerCase()} photo`}
        </button>

        {poseShots.length >= 2 && (
          <button onClick={makeCollage} disabled={making}
            className="mt-2.5 w-full rounded-full border border-[#cdd4bb] bg-[#fbf9f3] px-6 py-3 text-[14px] font-semibold text-[#3d4a32] active:scale-[0.99] disabled:opacity-50">
            {making ? 'Building…' : `${poseLabel} before / after`}
          </button>
        )}

        {photos === null ? (
          <p className="mt-8 text-center text-[13px] text-[#a39c8d]">Loading…</p>
        ) : photos.length > 0 ? (
          <div className="mt-6 space-y-5">
            {POSES.map((p) => {
              const shots = byPose[p.id] || []
              if (!shots.length) return null
              return (
                <div key={p.id}>
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#9a9482]">{p.label} · {shots.length}</p>
                  <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
                    {[...shots].reverse().map((ph) => (
                      <button key={ph.id} onClick={() => setViewing(ph)} className="relative aspect-[3/4] w-[30%] shrink-0 overflow-hidden rounded-xl border border-[#e6dfd0] bg-[#e8e2d5] active:scale-[0.98]">
                        <img src={ph.url} alt={ph.date} className="h-full w-full object-cover" />
                        <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/55 to-transparent px-1.5 pb-1 pt-4 text-left text-[10px] font-medium text-white">{fmtMD(ph.date)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        ) : null}
      </div>

      {/* enlarge + delete */}
      {viewing && (
        <div className="fixed inset-0 z-20 flex flex-col bg-black/85 fade-in" onClick={() => setViewing(null)}>
          <div className="flex shrink-0 items-center justify-between px-5 pt-5">
            <span className="text-[13px] font-medium text-white/80">{POSES.find((p) => p.id === viewing.pose)?.label} · {fmtMD(viewing.date)}</span>
            <button onClick={() => setViewing(null)} className="rounded-full px-3 py-1.5 text-[13px] font-medium text-white/80">Close</button>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center p-4"><img src={viewing.url} alt="" className="max-h-full max-w-full rounded-xl object-contain" /></div>
          <div className="shrink-0 px-6 pb-8" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => removeOne(viewing.id)} className="w-full rounded-full border border-[#e0b4b4]/60 px-6 py-3 text-[14px] font-medium text-[#f0c0c0]">Delete this photo</button>
          </div>
        </div>
      )}

      {/* collage result — long-press to save on iOS, or screenshot */}
      {collage && (
        <div className="fixed inset-0 z-20 flex flex-col bg-[#1a2016] fade-in">
          <div className="flex shrink-0 justify-end px-5 pt-5">
            <button onClick={() => setCollage(null)} className="rounded-full px-3 py-1.5 text-[13px] font-medium text-[#9aa581]">Close</button>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center p-5"><img src={collage} alt="Before and after" className="max-h-full max-w-full rounded-2xl object-contain shadow-[0_20px_50px_-20px_rgba(0,0,0,0.7)]" /></div>
          <div className="shrink-0 px-6 pb-8 text-center">
            <button onClick={() => shareImage(collage)} className="w-full rounded-full bg-[#3d4a32] px-6 py-3.5 text-[15px] font-semibold text-[#f4f1e8] active:scale-[0.99]">Share / Save</button>
            <p className="mt-2 text-[11px] text-[#6f7857]">Or press and hold the image to save it to Photos.</p>
          </div>
        </div>
      )}
    </div>,
    document.body,
  )
}

// Nearest logged weight to a date (kg), or null.
function weightNear(state, date) {
  const wl = state.weightLog || []
  if (!wl.length) return null
  const t = new Date(date + 'T00:00:00').getTime()
  let best = wl[0]
  for (const e of wl) if (Math.abs(new Date(e.date + 'T00:00:00') - t) < Math.abs(new Date(best.date + 'T00:00:00') - t)) best = e
  return best.kg
}

// Stitch two photos into a portrait before/after with dates + weights.
async function buildProgressCollage(before, after, state, poseLabel = '') {
  const load = (blob) => new Promise((res, rej) => { const i = new Image(); const u = URL.createObjectURL(blob); i.onload = () => res({ i, u }); i.onerror = () => rej(new Error('img')); i.src = u })
  const [B, A] = await Promise.all([load(before.blob), load(after.blob)])
  const W = 1080, H = 1350, gap = 20
  const c = document.createElement('canvas'); c.width = W; c.height = H
  const x = c.getContext('2d')
  x.fillStyle = '#1a2016'; x.fillRect(0, 0, W, H)
  x.fillStyle = '#f4f1e8'; x.font = '600 46px Georgia, "Times New Roman", serif'; x.textAlign = 'left'; x.textBaseline = 'alphabetic'; x.fillText('localfit', 46, 86)
  x.fillStyle = '#9aa581'; x.font = '600 24px system-ui, sans-serif'; x.textAlign = 'right'; x.fillText(`PROGRESS${poseLabel ? ` · ${poseLabel.toUpperCase()}` : ''}`, W - 46, 82)
  const top = 122, footH = 180, imgH = H - top - footH, colW = (W - gap * 3) / 2
  drawCover(x, B.i, gap, top, colW, imgH)
  drawCover(x, A.i, gap * 2 + colW, top, colW, imgH)
  const wb = weightNear(state, before.date), wa = weightNear(state, after.date)
  const fy = top + imgH + 54
  x.textAlign = 'left'; x.fillStyle = '#9aa581'; x.font = '600 24px system-ui'; x.fillText(fmtMD(before.date), gap + 8, fy)
  x.fillStyle = '#f4f1e8'; x.font = '600 36px system-ui'; if (wb != null) x.fillText(`${wb} kg`, gap + 8, fy + 44)
  x.textAlign = 'right'; x.fillStyle = '#9aa581'; x.font = '600 24px system-ui'; x.fillText(fmtMD(after.date), W - gap - 8, fy)
  x.fillStyle = '#f4f1e8'; x.font = '600 36px system-ui'; if (wa != null) x.fillText(`${wa} kg`, W - gap - 8, fy + 44)
  if (wb != null && wa != null) {
    const d = Math.round((wa - wb) * 10) / 10
    x.textAlign = 'center'; x.fillStyle = '#dfe6cf'; x.font = '600 32px system-ui'; x.fillText(`${d < 0 ? '−' : '+'}${Math.abs(d)} kg`, W / 2, fy + 44)
  }
  URL.revokeObjectURL(B.u); URL.revokeObjectURL(A.u)
  return c.toDataURL('image/jpeg', 0.92)
}
function drawCover(x, img, dx, dy, dw, dh) {
  const s = Math.max(dw / img.width, dh / img.height)
  const iw = img.width * s, ih = img.height * s
  x.save(); x.beginPath(); x.rect(dx, dy, dw, dh); x.clip()
  x.drawImage(img, dx + (dw - iw) / 2, dy + (dh - ih) / 2, iw, ih); x.restore()
}
// iOS-friendly save: Web Share with the image file if available, else download.
async function shareImage(dataUrl) {
  try {
    const blob = await (await fetch(dataUrl)).blob()
    const file = new File([blob], 'localfit-progress.jpg', { type: 'image/jpeg' })
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return }
  } catch { /* fall through */ }
  const a = document.createElement('a'); a.href = dataUrl; a.download = 'localfit-progress.jpg'; a.click()
}

// Format a low–high range to a step (0.5 kg, 1%). Collapses to a single number
// when the rounded bounds match — near-term projections where the band is tight.
function fmtRange(low, high, step) {
  const r = (n) => Math.round(n / step) * step
  const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1))
  const a = r(low), b = r(high)
  return a === b ? fmt(a) : `${fmt(a)}–${fmt(b)}`
}

// Full-screen viewer for the stats JSON: copy it (with or without the coaching
// prompt), share it, or read it. Everything's local; copying is the whole point.
function StatsExport({ state, today, onClose, initialLens }) {
  const [lensId, setLensId] = useState(initialLens && EXPORT_LENSES.some((l) => l.id === initialLens) ? initialLens : 'day')
  const [copied, setCopied] = useState(null)
  const lens = EXPORT_LENSES.find((l) => l.id === lensId) || EXPORT_LENSES[0]
  const json = useMemo(() => {
    try { return JSON.stringify(lens.build(state, today, new Date()), null, 2) } catch (e) { return `// couldn't build this view: ${e.message}` }
  }, [lens, state, today])
  const withPrompt = `${lens.prompt}\n\nDATA:\n${json}`
  useEffect(() => {
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])
  const copy = async (text, which) => {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text)
      else { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove() }
      setCopied(which); setTimeout(() => setCopied(null), 1600)
    } catch { setCopied('err'); setTimeout(() => setCopied(null), 1600) }
  }
  const share = async () => {
    try { if (navigator.share) await navigator.share({ text: withPrompt }) } catch { /* cancelled */ }
  }
  const btn = 'flex-1 rounded-full px-4 py-3 text-[13px] font-semibold active:scale-[0.99]'
  return createPortal(
    <div className="fixed inset-0 z-[60] flex flex-col overflow-hidden overscroll-none bg-[#f1ede4] sk-takeover-in">
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col px-5 pt-6">
        <button onClick={onClose} className="mb-4 inline-flex items-center gap-1 text-sm font-medium text-[#6f6a5d]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>Back
        </button>
        <h1 className="font-display text-[24px] font-semibold text-[#23211c]">Ask an AI to judge you</h1>
        <p className="mt-1 text-[13px] leading-snug text-[#8a8474]">Pick what you want judged. Each option copies a focused prompt plus just the right data — paste it into ChatGPT or Claude and go.</p>

        {/* Lens picker — one tap chooses what gets analysed */}
        <div className="mt-4 grid grid-cols-2 gap-2">
          {EXPORT_LENSES.map((l) => (
            <button key={l.id} onClick={() => setLensId(l.id)}
              className={`rounded-2xl border px-3.5 py-2.5 text-left transition active:scale-[0.99] ${l.id === lensId ? 'border-[#3d4a32] bg-[#eef0e6]' : 'border-[#e0d9c9] bg-[#fbf9f3]'}`}>
              <span className="block text-[13px] font-semibold text-[#23211c]">{l.label}</span>
              <span className="mt-0.5 block text-[11px] leading-snug text-[#8a8474]">{l.blurb}</span>
            </button>
          ))}
        </div>

        {/* The exact question that ships above the data, so you know what you're asking */}
        <div className="mt-3 rounded-2xl border border-[#cdd4bb] bg-[#eef0e6] px-4 py-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#6b7355]">The prompt</p>
          <p className="mt-1 text-[12.5px] leading-snug text-[#33413a]">{lens.prompt}</p>
        </div>

        <div className="mt-3 flex gap-2">
          <button onClick={() => copy(withPrompt, 'prompt')} className={`${btn} bg-[#3d4a32] text-[#f4f1e8]`}>{copied === 'prompt' ? 'Copied!' : 'Copy prompt + data'}</button>
          <button onClick={() => copy(json, 'json')} className={`${btn} max-w-[130px] border border-[#cdd4bb] bg-[#fbf9f3] text-[#3d4a32]`}>{copied === 'json' ? 'Copied!' : 'Data only'}</button>
          {typeof navigator !== 'undefined' && navigator.share && (
            <button onClick={share} className={`${btn} max-w-[72px] border border-[#cdd4bb] bg-[#fbf9f3] text-[#3d4a32]`}>Share</button>
          )}
        </div>
        {copied === 'err' && <p className="mt-2 text-[12px] text-[#8a2e2e]">Couldn't copy — select the text below and copy manually.</p>}

        <pre className="mt-4 mb-6 min-h-0 flex-1 overflow-auto whitespace-pre rounded-2xl border border-[#e0d9c9] bg-[#23291f] p-4 text-[11px] leading-relaxed text-[#dfe6cf]">{json}</pre>
      </div>
    </div>,
    document.body,
  )
}

// Training adherence, the honest way: rolling PPL rotation (not a Monday count)
// plus a weekly effective-set audit per muscle. Surfaces "Legs is next", the
// distribution, and any lagging/over-loaded muscle — no new nav, lives in Review.
function TrainingReview({ training }) {
  const rot = training.rotation
  const audit = training.audit
  const rc = training.rotationCoach
  const label = { push: 'Push', pull: 'Pull', legs: 'Legs' }
  const barStatus = {
    under: 'bg-[#f0dcc9]', low: 'bg-[#efe4cf]', ok: 'bg-[#cbd6b3]', high: 'bg-[#efe4cf]', excessive: 'bg-[#f0dcc9]',
  }
  return (
    <section className="mt-4 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-5">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-[18px] font-semibold text-[#23211c]">Your rotation</h2>
        <span className="text-[12px] text-[#6b6857]">{rot.completedRotations28} full rotation{rot.completedRotations28 === 1 ? '' : 's'} · 28d</span>
      </div>
      {rc && (
        <p className="mt-2 text-[14px] leading-snug text-[#23291f]"><span className="font-semibold">{rc.headline}</span> {rc.detail}</p>
      )}
      {/* Per-type distribution over 28 days */}
      <div className="mt-3 grid grid-cols-3 gap-2">
        {['push', 'pull', 'legs'].map((t) => {
          const isNext = rot.next === t
          const isOverdue = rot.overdueType === t
          return (
            <div key={t} className={`rounded-2xl border px-3 py-2.5 ${isNext ? 'border-[#3d4a32] bg-[#eef0e6]' : 'border-[#e6dfd0] bg-[#ffffff88]'}`}>
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#23291f]">{label[t]}</span>
                {isNext && <span className="rounded-full bg-[#3d4a32] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[#f4f1e8]">Next</span>}
              </div>
              <div className="mt-1 text-[11px] text-[#6b6857]">
                {rot.dist28[t]}× · {rot.daysSince[t] == null ? 'not yet' : rot.daysSince[t] === 0 ? 'today' : `${rot.daysSince[t]}d ago`}
              </div>
              {isOverdue && <div className="mt-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#8a5a1e]">Overdue</div>}
            </div>
          )
        })}
      </div>
      {/* Weekly effective-set audit per muscle */}
      {audit?.hasData && (
        <div className="mt-4">
          <div className="flex items-center justify-between">
            <h3 className="text-[13px] font-semibold uppercase tracking-wide text-[#6b6857]">Weekly sets by muscle</h3>
            <span className="text-[11px] text-[#8a8474]">effective · 7d</span>
          </div>
          <div className="mt-2 flex flex-col gap-1.5">
            {audit.rows.map((r) => {
              const frac = Math.max(0.04, Math.min(1, r.sets / r.high))
              const off = r.status === 'under' || r.status === 'low' || r.status === 'high' || r.status === 'excessive'
              return (
                <div key={r.key} className="flex items-center gap-2">
                  <span className="w-[74px] shrink-0 text-[12px] text-[#33322c]">{r.label}</span>
                  <div className="relative h-2.5 flex-1 overflow-hidden rounded-full bg-[#ece6d8]">
                    <div className={`h-full rounded-full ${barStatus[r.status] || 'bg-[#cbd6b3]'}`} style={{ width: `${frac * 100}%` }} />
                  </div>
                  <span className={`w-[52px] shrink-0 text-right text-[11px] tabular-nums ${off ? 'font-semibold text-[#8a5a1e]' : 'text-[#6b6857]'}`}>{r.sets} / {r.low}–{r.high}</span>
                </div>
              )
            })}
          </div>
          <p className="mt-2 text-[11px] leading-snug text-[#8a8474]">A working set counts 1.0 to its primary muscle, 0.5 to each secondary. Bars past the range read amber.</p>
        </div>
      )}
    </section>
  )
}

function ReviewView({ state, today, onApply }) {
  const R = buildReview(state, today)
  const [applied, setApplied] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const tone = {
    excellent: { chip: 'bg-[#dfe6cf] text-[#3d4a32]', word: 'Excellent' },
    good: { chip: 'bg-[#dfe6cf] text-[#3d4a32]', word: 'On track' },
    aggressive: { chip: 'bg-[#f0dcc9] text-[#8a5a1e]', word: 'Too hard' },
    behind: { chip: 'bg-[#f0dcc9] text-[#8a5a1e]', word: 'Drifting' },
    building: { chip: 'bg-[#e6e2d6] text-[#6f6a5d]', word: 'Building' },
    starting: { chip: 'bg-[#e6e2d6] text-[#6f6a5d]', word: 'New' },
  }[R.standing] || { chip: 'bg-[#e6e2d6] text-[#6f6a5d]', word: '—' }
  const bf = R.bodyFat, p = R.pacing
  const paceAccent = ['aggressive', 'behind', 'stalled', 'behind-pace', 'protein-first'].includes(p.verdict)
    ? 'border-[#e7d4b6] bg-[#f7ecd6]' : p.verdict === 'no-data' || p.verdict === 'building'
    ? 'border-[#e6dfd0] bg-[#fbf9f3]' : 'border-[#cdd4bb] bg-[#eef0e6]'
  const staleLabel = { stale: 'Reading is stale', aging: 'Reading is aging' }[p.measurementConfidence]
  const Item = ({ children, good }) => (
    <li className="flex items-start gap-2.5 py-1.5">
      <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${good ? 'bg-[#3d4a32]' : 'bg-[#c08a4a]'}`} />
      <span className="text-[14px] leading-snug text-[#33322c]">{children}</span>
    </li>
  )

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[11px] font-medium uppercase tracking-[0.22em] text-[#9a9482]">Coach's review</p>
        <span className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-semibold uppercase tracking-wider ${tone.chip}`}>{tone.word}</span>
      </div>

      {exportOpen && <StatsExport state={state} today={today} onClose={() => setExportOpen(false)} />}

      {/* Top-line standing — the coach's one-sentence verdict */}
      <section className="mt-3 rounded-[28px] bg-[#23291f] px-6 py-7 shadow-[0_18px_40px_-24px_rgba(35,41,31,0.7)]">
        <h1 className="font-display text-[26px] font-semibold leading-[1.16] text-[#f4f1e8]">{R.verdictWord}</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-[#cfccba]">{R.topline}</p>
        {R.hasData && (
          <p className="mt-4 text-[12px] uppercase tracking-[0.16em] text-[#9aa581]">{R.daysTracked} days in{R.overall != null ? ` · overall ${R.overall}/10` : ''}</p>
        )}
      </section>

      {/* Hand your numbers to an outside AI coach for a second opinion */}
      <button onClick={() => setExportOpen(true)}
        className="mt-3 flex w-full items-center justify-between gap-3 rounded-2xl border border-[#cdd4bb] bg-[#eef0e6] px-5 py-4 text-left transition active:scale-[0.99] hover:bg-[#e8ecdd]">
        <span className="flex items-center gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#3d4a32]">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#f4f1e8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l1.9 4.6L18.5 9l-4.6 1.9L12 15.5l-1.9-4.6L5.5 9l4.6-1.4z" /><path d="M18 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" /></svg>
          </span>
          <span className="min-w-0">
            <span className="block font-display text-[16px] font-semibold text-[#23291f]">Ask an AI to judge you</span>
            <span className="block text-[12px] text-[#6b7355]">Copy a focused prompt — diet, training, fat loss, recovery, or your whole day.</span>
          </span>
        </span>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#7d8a5f" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d="m9 18 6-6-6-6" /></svg>
      </button>

      {/* Body fat — the primary goal, led first */}
      <section className="mt-4 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-5">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-[18px] font-semibold text-[#23211c]">Body fat</h2>
          {staleLabel
            ? <span className="rounded-full bg-[#f0dcc9] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#8a5a1e]">{staleLabel}</span>
            : <span className="text-[11px] uppercase tracking-[0.18em] text-[#9a9482]">the goal</span>}
        </div>
        {p.measurementConfidence === 'stale' && (
          <p className="mt-2 rounded-xl bg-[#f7ecd6] px-3 py-2 text-[12px] leading-snug text-[#8a5a1e]">Your last body-fat reading is {p.bfStaleDays} days old — treat the % and its projections as low-confidence, and re-measure (tape is enough) to make the read honest again. Weight and waist trends still hold.</p>
        )}
        {bf.has ? (
          <>
            <div className="mt-3 flex items-end gap-4">
              <div>
                <p className="font-display text-[34px] font-semibold leading-none text-[#23211c]">{bf.now}<span className="text-[18px] text-[#9a9482]">%</span></p>
                <p className="mt-1 text-[12px] text-[#8a8474]">now</p>
              </div>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#b3ac9c" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mb-2.5"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
              <div>
                <p className="font-display text-[34px] font-semibold leading-none text-[#3d4a32]">{bf.target}<span className="text-[18px] text-[#9aa581]">%</span></p>
                <p className="mt-1 text-[12px] text-[#8a8474]">target</p>
              </div>
              {bf.pointsOff != null && bf.pointsOff > 0 && (
                <p className="mb-1 ml-auto text-right text-[13px] text-[#8a8474]">{bf.pointsOff} pts to go</p>
              )}
            </div>
            <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 border-t border-[#ece5d7] pt-3 text-[13px]">
              {bf.start != null && <span className="text-[#8a8474]">Start <span className="font-medium text-[#33322c]">{bf.start}%</span></span>}
              {bf.pointsLost != null && bf.pointsLost !== 0 && <span className="text-[#8a8474]">{bf.pointsLost > 0 ? 'Lost' : 'Up'} <span className="font-medium text-[#33322c]">{Math.abs(bf.pointsLost)} pts</span></span>}
              {bf.weightLost != null && bf.weightLost !== 0 && <span className="text-[#8a8474]">Scale <span className="font-medium text-[#33322c]">{bf.weightLost > 0 ? '−' : '+'}{Math.abs(bf.weightLost)} kg</span></span>}
              {bf.weeksLeft != null && <span className="text-[#8a8474]">Deadline <span className="font-medium text-[#33322c]">{bf.weeksLeft} wk</span></span>}
            </div>
            {bf.waistToHeight != null && (
              <p className="mt-3 border-t border-[#ece5d7] pt-3 text-[13px] text-[#8a8474]">
                Waist-to-height <span className="font-medium text-[#33322c]">{bf.waistToHeight}</span> · {bf.waistToHeight <= 0.5 ? 'in the healthy zone' : `working toward below 0.50`}
                <span className="block text-[12px] text-[#a39c8d]">A steadier long-term health read than body-fat %, and it holds when the % is noisy.</span>
              </p>
            )}
          </>
        ) : (
          <p className="mt-2 text-[14px] text-[#8a8474]">No body-fat estimate yet. Log one from the dashboard and this fills in with your real trend.</p>
        )}
      </section>

      {/* Trajectory — actual + trend vs the pace you should be on */}
      {(state.weightLog || []).length >= 2 && (
        <section className="mt-4 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-5">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-[18px] font-semibold text-[#23211c]">Trajectory</h2>
            <span className="text-[11px] uppercase tracking-[0.18em] text-[#9a9482]">actual vs plan</span>
          </div>
          <p className="mt-1 mb-3 text-[13px] text-[#8a8474]">Your trend against the pace you need for the goal and what your deficit predicts.</p>
          <WeightTimeline state={state} today={today} variant="full" />
        </section>
      )}

      {/* Milestones — at the current trend, where he lands on the dates he cares about */}
      {R.milestones?.rows?.length > 0 && (
        <section className="mt-4 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-5">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-[18px] font-semibold text-[#23211c]">Where you're headed</h2>
            <span className="text-[11px] uppercase tracking-[0.18em] text-[#9a9482]">at this trend</span>
          </div>
          {R.milestones.canProject ? (
            <p className="mt-1 mb-3 text-[13px] text-[#8a8474]">
              A range from {R.milestones.wNow} kg{R.milestones.bfNow != null ? ` · ${R.milestones.bfNow}%` : ''} today: the low end holds your ~{R.milestones.perWeek?.toFixed(2)} kg/wk, the high end assumes it slows as you lean out.
            </p>
          ) : (
            <p className="mt-1 mb-3 text-[13px] text-[#8a8474]">Your trend is flat right now — these hold near today's {R.milestones.wNow} kg until the scale moves. Log a few more weigh-ins to project forward.</p>
          )}
          <ul className="divide-y divide-[#ece5d7]">
            {R.milestones.rows.map((m) => (
              <li key={m.dateIso} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-[#23211c]">{m.label}</p>
                  <p className="mt-0.5 text-[12px] text-[#8a8474]">{m.dateLabel} · in {m.daysAhead} day{m.daysAhead === 1 ? '' : 's'}</p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-display text-[21px] font-semibold leading-none text-[#23211c]">
                    {fmtRange(m.weightLow, m.weightHigh, 0.5)}<span className="text-[13px] font-normal text-[#9a9482]"> kg</span>
                  </p>
                  {m.bfLow != null && (
                    <p className="mt-1 text-[12px] font-medium text-[#3d4a32]">{fmtRange(m.bfLow, m.bfHigh, 1)}% bf</p>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-3 flex items-start gap-2 rounded-xl bg-[#f3efe6] px-3 py-2 text-[12px] leading-snug text-[#7a7568]">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#a39877" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0"><circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" /></svg>
            <span>The band widens further out because loss slows as you lean — and recent drops still carry some water. Near dates are tight; the far ones are a spread, not a promise.</span>
          </p>
        </section>
      )}

      {/* Pacing — rate-based and health-aware */}
      <section className={`mt-4 rounded-3xl border p-5 ${paceAccent}`}>
        <div className="flex items-center justify-between">
          <h2 className="font-display text-[18px] font-semibold text-[#23211c]">Your pace</h2>
          {p.lossPerWk != null && (
            <span className="text-[12px] text-[#6b6857]">~{p.lossPerWk.toFixed(2)} kg/wk{p.neededPerWk != null ? ` · need ${p.neededPerWk.toFixed(2)}` : ''}</span>
          )}
        </div>
        {(p.lossRateVerdict && p.lossRateVerdict !== 'unknown') && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${p.lossRateVerdict === 'aggressive' || p.lossRateVerdict === 'stalled' ? 'bg-[#f0dcc9] text-[#8a5a1e]' : 'bg-[#dfe6cf] text-[#3d4a32]'}`}>Rate: {p.lossRateVerdict}</span>
            {p.deadlineVerdict && p.deadlineVerdict !== 'unknown' && (
              <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${p.deadlineVerdict === 'on-pace' ? 'bg-[#dfe6cf] text-[#3d4a32]' : 'bg-[#f0dcc9] text-[#8a5a1e]'}`}>Deadline: {p.deadlineVerdict}</span>
            )}
          </div>
        )}
        <p className="mt-2 text-[15px] font-medium text-[#23211c]">{p.headline}</p>
        <p className="mt-1 text-[13px] leading-relaxed text-[#6b6857]">{p.detail}</p>
        {p.projection && (
          <p className="mt-3 rounded-xl bg-[#ffffff88] px-3 py-2 text-[13px] text-[#33322c]">
            At this rate you reach {bf.target}% around <span className="font-semibold">{p.projection.hitLabel}</span>
            {p.projection.vsWeeks >= 0
              ? ` — about ${p.projection.vsWeeks} week${p.projection.vsWeeks === 1 ? '' : 's'} ahead of your deadline.`
              : ` — about ${Math.abs(p.projection.vsWeeks)} week${Math.abs(p.projection.vsWeeks) === 1 ? '' : 's'} past your deadline.`}
          </p>
        )}
        <p className="mt-3 flex items-start gap-2 text-[14px] leading-snug text-[#23291f]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#3d4a32" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
          <span className="font-medium">{p.prescription}</span>
        </p>
      </section>

      {/* Pillars — the five habit scores */}
      {R.overall != null && (
        <section className="mt-4 rounded-3xl bg-[#23291f] px-5 py-6">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-[18px] font-semibold text-[#f4f1e8]">The pillars</h2>
            {R.weakest && R.strongest && R.weakest.key !== R.strongest.key && (
              <span className="text-[12px] text-[#9aa581]">{R.strongest.label} leads · {R.weakest.label} lags</span>
            )}
          </div>
          <div className="mt-4 flex justify-between gap-1">
            {R.pillars.map((pl) => <ScoreRing key={pl.key} score={pl.score} label={pl.label} />)}
          </div>
        </section>
      )}

      {/* Training rotation + muscle-set audit */}
      {R.training?.rotation?.total > 0 && <TrainingReview training={R.training} />}

      {/* Wins */}
      {R.wins.length > 0 && (
        <section className="mt-4 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-5">
          <h2 className="font-display text-[18px] font-semibold text-[#23211c]">What you've earned</h2>
          <ul className="mt-1">{R.wins.map((t, i) => <Item key={i} good>{t}</Item>)}</ul>
        </section>
      )}

      {/* Gaps */}
      {R.gaps.length > 0 && (
        <section className="mt-4 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-5">
          <h2 className="font-display text-[18px] font-semibold text-[#23211c]">Where you're slipping</h2>
          <ul className="mt-1">{R.gaps.map((t, i) => <Item key={i}>{t}</Item>)}</ul>
        </section>
      )}

      {/* How to pace from here */}
      <section className="mt-4 rounded-3xl border border-[#cdd4bb] bg-[#eef0e6] p-5">
        <h2 className="font-display text-[18px] font-semibold text-[#23291f]">How to pace yourself</h2>
        <ol className="mt-2 flex flex-col gap-2.5">
          {R.pacePlan.map((t, i) => (
            <li key={i} className="flex items-start gap-3">
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#3d4a32] text-[12px] font-semibold text-[#f4f1e8]">{i + 1}</span>
              <span className="text-[14px] leading-snug text-[#23291f]">{t}</span>
            </li>
          ))}
        </ol>
      </section>

      {/* Apply the plan — turn the verdict into concrete, reversible targets */}
      {applied ? (
        <section className="mt-4 rounded-3xl border border-[#cdd4bb] bg-[#eef0e6] p-5 text-center fade-in">
          <span className="mx-auto mb-2 grid h-10 w-10 place-items-center rounded-full bg-[#3d4a32]">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#f4f1e8" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
          </span>
          <p className="font-display text-[17px] font-semibold text-[#23291f]">Plan applied</p>
          <p className="mt-1 text-[13px] text-[#6b7355]">Your targets are updated across the app. Change any of them anytime from your profile.</p>
        </section>
      ) : R.suggestions.length > 0 ? (
        <section className="mt-4 rounded-3xl border border-[#cdd4bb] bg-[#eef0e6] p-5">
          <h2 className="font-display text-[18px] font-semibold text-[#23291f]">Apply the coach's plan</h2>
          <p className="mt-1 text-[13px] text-[#6b7355]">One tap sets these targets. All reversible.</p>
          <ul className="mt-3 flex flex-col divide-y divide-[#dbe0cd]">
            {R.suggestions.map((s) => (
              <li key={s.id} className="py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[14px] font-medium text-[#23291f]">{s.title}</span>
                  <span className="shrink-0 text-[13px] tabular-nums text-[#4a5238]">
                    <span className="text-[#9a9482] line-through">{s.from}</span>
                    <span className="mx-1.5 text-[#7d8a5f]">→</span>
                    <span className="font-semibold text-[#3d4a32]">{s.to}</span>
                    <span className="ml-2 rounded-full bg-[#dfe6cf] px-2 py-0.5 text-[11px] font-semibold text-[#3d4a32]">{s.delta}</span>
                  </span>
                </div>
                <p className="mt-1 text-[12px] leading-snug text-[#6b7355]">{s.why}</p>
              </li>
            ))}
          </ul>
          <button onClick={() => { onApply?.(R.applyPatch); setApplied(true) }}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-[#3d4a32] px-5 py-3.5 text-[15px] font-semibold text-[#f4f1e8] transition active:scale-[0.99]">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
            Apply the coach's plan
          </button>
        </section>
      ) : R.hasData ? (
        <section className="mt-4 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-5 text-center">
          <p className="text-[14px] text-[#6b6857]">Your targets already match the plan — nothing to change. Keep executing.</p>
        </section>
      ) : null}

      <p className="mt-8 text-center text-[12px] text-[#a39c8d]">Consistency over intensity. One step at a time.</p>
    </div>
  )
}

// Full-screen PR board: the best set on each main lift, with date + how far it's
// come. Best set is picked by estimated 1RM but shown literally as weight × reps.
// Today's Plate — the prescribed day: defined meals at defined times, each a tap
// into the guided RecipeFlow (lunch on office days opens the restaurant rotation).
function PlateCard({ state, today, onOpen, onBrowse }) {
  const plate = todaysPlate(state, today)
  if (!plate.length) return null
  return (
    <div className="mt-3 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-4">
      <div className="flex items-center justify-between">
        <h3 className="font-display text-[17px] font-semibold text-[#23211c]">Today's Plate</h3>
        <span className="text-[11px] uppercase tracking-[0.18em] text-[#9a9482]">prescribed</span>
      </div>
      <div className="mt-2 flex flex-col divide-y divide-[#ece5d7]">
        {plate.map((meal, n) => (
          <button key={n} onClick={() => (meal.pick ? onBrowse() : onOpen(meal.recipeId))}
            className="flex items-center gap-3 py-2.5 text-left active:opacity-70">
            <span className="w-11 shrink-0 text-[12px] font-medium tabular-nums text-[#9a9482]">{meal.time}</span>
            <span className={`h-4 w-4 shrink-0 rounded-full border ${meal.done ? 'border-[#3d4a32] bg-[#3d4a32]' : 'border-[#cfc7b5]'}`} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-medium text-[#23211c]">{meal.pick ? 'Pick your lunch' : (meal.recipe?.name || meal.label)}</span>
              <span className="block truncate text-[12px] text-[#9a9482]">
                {meal.label}{meal.macros ? ` · ${meal.macros.kcal} cal · ${meal.macros.protein}g P` : meal.pick ? ' · office rotation' : ''}
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

// Pantry stock + shopping list. Tap a stock chip to cycle Stocked → Low → Out;
// the shopping list is everything Low/Out, and "Log haul" flips it all back.
function GroceriesView({ state, today, onStock, onHaul, onClose }) {
  const [open, setOpen] = useState({}) // which pantry tiers are expanded (default collapsed)
  const [horizon, setHorizon] = useState(7) // grocery-from-plan horizon (days)
  const list = shoppingList(state)
  const planGroceries = state.profile?.program ? weeklyGroceryPlan(state.profile, today, horizon) : []
  const due = restockDue(state, today)
  const byTier = {}
  for (const g of GROCERY_CATALOG) { (byTier[g.perishability] ||= []).push(g) }
  const chip = (lvl) => lvl === 'out' ? 'border-[#b5503f] text-[#b5503f]' : lvl === 'low' ? 'border-[#a8842a] text-[#a8842a]' : 'border-[#cfc7b5] text-[#8a8474]'
  const Row = ({ it, lvl }) => (
    <button onClick={() => onStock(it.id, cycleStock(lvl))} className="flex w-full items-center justify-between gap-3 py-2 text-left active:opacity-70">
      <span className="truncate text-[14px] text-[#23211c]">{it.name}</span>
      <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${chip(lvl)}`}>{STOCK_LABEL[lvl]}</span>
    </button>
  )
  return createPortal(
    <div className="fixed inset-0 z-50 overflow-y-auto overscroll-none bg-[#f1ede4] sk-takeover-in">
      <div className="mx-auto max-w-xl px-5 pb-16 pt-6">
        <button onClick={onClose} className="mb-4 inline-flex items-center gap-1 text-sm font-medium text-[#6f6a5d]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>Back
        </button>
        <h1 className="font-display text-[24px] font-semibold text-[#23211c]">Groceries</h1>
        <p className="mt-1 text-[13px] text-[#8a8474]">Tap a chip to cycle Stocked → Low → Out. The shopping list builds itself.</p>

        {due.due && (
          <div className="mt-4 rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] p-4">
            <p className="text-[14px] font-medium text-[#23211c]">Grocery day — {due.low} item{due.low > 1 ? 's' : ''} to restock{due.out ? ", something's out" : ''}.</p>
            <p className="mt-0.5 text-[12px] text-[#8a8474]">{due.daysSince >= 900 ? 'No haul logged yet.' : `${due.daysSince} day${due.daysSince === 1 ? '' : 's'} since your last haul (every ${due.cadence}).`}</p>
          </div>
        )}

        {planGroceries.length > 0 && (
          <div className="mt-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[12px] font-semibold uppercase tracking-[0.18em] text-[#9a9482]">For your meal plan</h2>
              <div className="flex gap-1">
                {[3, 4, 7].map((d) => (
                  <button key={d} onClick={() => setHorizon(d)} className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${horizon === d ? 'bg-[#3d4a32] text-[#f4f1e8]' : 'border border-[#d8d1c2] text-[#6f6a5d]'}`}>{d}d</button>
                ))}
              </div>
            </div>
            <p className="mt-0.5 text-[12px] text-[#8a8474]">What the next {horizon} days of planned meals need (servings). Items you already have are dimmed — tap any to update stock.</p>
            <div className="mt-2 divide-y divide-[#ece5d7] rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] px-3">
              {planGroceries.map(({ groceryId, servings }) => {
                const it = GROCERY_BY_ID[groceryId]
                if (!it) return null
                const lvl = stockLevel(state, groceryId)
                const have = lvl === 'stocked'
                return (
                  <button key={groceryId} onClick={() => onStock(groceryId, cycleStock(lvl))} className="flex w-full items-center justify-between gap-3 py-2 text-left active:opacity-70">
                    <span className={`min-w-0 truncate text-[14px] ${have ? 'text-[#a9a393]' : 'text-[#23211c]'}`}>{it.name}<span className="text-[12px] text-[#9a9482]"> · {servings} serving{servings > 1 ? 's' : ''}</span></span>
                    <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${chip(lvl)}`}>{have ? 'Have' : STOCK_LABEL[lvl]}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {list.length > 0 && (
          <div className="mt-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[12px] font-semibold uppercase tracking-[0.18em] text-[#9a9482]">Shopping list</h2>
              <button onClick={onHaul} className="rounded-full bg-[#3d4a32] px-3.5 py-1.5 text-[12px] font-semibold text-[#f4f1e8]">Log haul</button>
            </div>
            <div className="mt-2 space-y-3">
              {list.map(({ group, items }) => (
                <div key={group} className="rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] p-3">
                  <p className="px-1 text-[11px] font-medium uppercase tracking-wider text-[#a39c8d]">{group}</p>
                  <div className="mt-1 divide-y divide-[#ece5d7]">{items.map(({ item, level }) => <Row key={item.id} it={item} lvl={level} />)}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        <h2 className="mt-6 text-[12px] font-semibold uppercase tracking-[0.18em] text-[#9a9482]">Your pantry</h2>
        <p className="mt-0.5 text-[12px] text-[#a39c8d]">Grouped by how long it lasts — stockpile the stable stuff, buy fresh often.</p>
        <div className="mt-2 space-y-3">
          {PERISH_TIERS.filter((t) => byTier[t]).map((t) => (
            <div key={t} className="rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] p-3">
              <button onClick={() => setOpen((o) => ({ ...o, [t]: !o[t] }))}
                className="flex w-full items-center justify-between px-1 py-0.5 text-left active:opacity-70">
                <span className="min-w-0">
                  <span className="text-[12px] font-semibold text-[#23211c]">{PERISH_META[t].label}</span>
                  <span className="text-[11px] text-[#a39c8d]"> · {byTier[t].length} · {PERISH_META[t].hint}</span>
                </span>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#a39c8d" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 transition-transform duration-200 ${open[t] ? 'rotate-180' : ''}`}><path d="m6 9 6 6 6-6" /></svg>
              </button>
              {open[t] && <div className="mt-1 divide-y divide-[#ece5d7]">{byTier[t].map((it) => <Row key={it.id} it={it} lvl={stockLevel(state, it.id)} />)}</div>}
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  )
}

function LiftsView({ state, today, onClose }) {
  const lifts = bestLifts(state)
  const hasAny = lifts.some((l) => l.best)
  const goals = strengthGoalsFor(state, today)
  const dayLabel = { push: 'Push', pull: 'Pull', legs: 'Legs' }
  return createPortal(
    <div className="fixed inset-0 z-50 overflow-y-auto overscroll-none bg-[#f1ede4] sk-takeover-in">
      <div className="mx-auto max-w-xl px-5 pb-16 pt-6">
        <button onClick={onClose} className="mb-4 inline-flex items-center gap-1 text-sm font-medium text-[#6f6a5d]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>Back
        </button>
        <h1 className="font-display text-[24px] font-semibold text-[#23211c]">Your lifts</h1>
        <p className="mt-1 text-[13px] text-[#8a8474]">Your strength goals, then the best set on every main lift.</p>

        {/* Strength goals — concrete targets with a deadline and a pace read */}
        <section className="mt-5">
          <h2 className="mb-2 text-[12px] font-semibold uppercase tracking-[0.18em] text-[#9a9482]">Goals by year-end</h2>
          <div className="space-y-2.5">
            {goals.map((g) => <StrengthGoalCard key={g.id} g={g} />)}
          </div>
        </section>

        <h2 className="mb-2 mt-7 text-[12px] font-semibold uppercase tracking-[0.18em] text-[#9a9482]">Personal records</h2>

        {!hasAny ? (
          <p className="mt-6 text-[14px] leading-relaxed text-[#8a8474]">No working sets logged yet. Once you finish a session, your bench, squat, RDL, press, row and pulldown records will show here.</p>
        ) : (
          <div className="mt-5 space-y-3">
            {lifts.map((l) => (
              <div key={l.id} className="rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] p-4">
                <div className="flex items-baseline justify-between">
                  <p className="font-display text-[17px] font-semibold text-[#23211c]">{l.name}{l.db && <span className="ml-1.5 text-[11px] font-normal text-[#a39c8d]">· per dumbbell</span>}</p>
                  <span className="text-[10px] uppercase tracking-wider text-[#a39c8d]">{dayLabel[l.day] || l.day}</span>
                </div>
                {l.best ? (
                  <>
                    <div className="mt-1.5 flex items-baseline gap-2">
                      <span className="font-display text-[26px] font-semibold text-[#3d4a32]">{l.best.weight}<span className="text-[15px] font-normal text-[#8a8474]"> lb × {l.best.reps}</span></span>
                      <span className="text-[12px] text-[#a39c8d]">≈ {Math.round(l.best.e1rm)} lb 1RM</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-[#8a8474]">
                      <span>PR on {fmtMD(l.best.date)}</span>
                      {l.sessions > 1 && l.trend > 0 && <span className="font-medium text-[#5b6745]">▲ +{l.trend} lb since {fmtMD(l.first.date)}</span>}
                      {l.sessions > 1 && l.trend <= 0 && <span>{l.sessions} sessions logged</span>}
                      {l.sessions === 1 && <span>first session on record</span>}
                    </div>
                  </>
                ) : (
                  <p className="mt-1.5 text-[13px] text-[#a39c8d]">No sets logged yet</p>
                )}
                <LiftMilestones id={l.id} topWeight={l.topWeight || 0} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}

// One strength goal: current vs target, a pace-coloured progress bar, and the
// coach's read on whether the recent trend gets there by the deadline.
function StrengthGoalCard({ g }) {
  const unit = g.unit === 'lb' ? (g.perDumbbell ? 'lb/DB' : 'lb') : g.unit
  const tone = g.achieved ? 'bg-[#3d6a32]' : g.onPace === false ? 'bg-[#c08a4a]' : 'bg-[#3d4a32]'
  const daysChip = g.achieved ? 'Hit' : g.daysLeft > 0 ? `${g.daysLeft}d left` : 'Due'
  return (
    <div className="rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] p-4">
      <div className="flex items-baseline justify-between gap-2">
        <div className="min-w-0">
          <p className="font-display text-[16px] font-semibold text-[#23211c]">{g.name}</p>
          <p className="text-[11px] text-[#a39c8d]">{g.basis}</p>
        </div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${g.achieved ? 'bg-[#dfe6cf] text-[#3d4a32]' : g.onPace === false ? 'bg-[#f0dcc9] text-[#8a5a1e]' : 'bg-[#eef0e6] text-[#6b7355]'}`}>{daysChip}</span>
      </div>
      <div className="mt-2 flex items-baseline gap-2">
        <span className="font-display text-[24px] font-semibold text-[#3d4a32]">{g.current}</span>
        <span className="text-[13px] text-[#8a8474]">/ {g.target} {unit}</span>
        {!g.achieved && g.remaining > 0 && <span className="ml-auto text-[12px] text-[#8a8474]">{g.remaining} to go</span>}
      </div>
      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#e6dfd0]">
        <div className={`h-full rounded-full transition-all ${tone}`} style={{ width: `${g.pct}%` }} />
      </div>
      <p className="mt-2 text-[12px] leading-snug text-[#6b6857]">{g.line}</p>
    </div>
  )
}

// Plate-milestone progress for one lift: a bar to the next landmark + the full
// ladder as pips (cleared = filled olive, next = outlined, future = faint).
function LiftMilestones({ id, topWeight }) {
  const p = liftProgress(id, topWeight)
  if (!p.ladder.length) return null
  const label = (w) => `${w} lb${plateLabel(id, w) ? ` · ${plateLabel(id, w)}` : ''}`
  return (
    <div className="mt-3 border-t border-[#efe9dc] pt-3">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-[#8a8474]">
          {p.maxed ? 'Every milestone cleared.' : topWeight > 0 ? `Next: ${label(p.next)}` : `First target: ${label(p.next)}`}
        </span>
        {!p.maxed && topWeight > 0 && <span className="font-medium text-[#3d4a32]">{p.next - topWeight} lb to go</span>}
      </div>
      {!p.maxed && (
        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#e6dfd0]">
          <div className="h-full rounded-full bg-[#3d4a32] transition-all" style={{ width: `${Math.round(p.frac * 100)}%` }} />
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-1">
        {p.ladder.map((w) => {
          const hit = topWeight >= w, isNext = w === p.next
          return (
            <span key={w} className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
              hit ? 'bg-[#3d4a32] text-[#f4f1e8]' : isNext ? 'border border-[#9aa581] text-[#5b6745]' : 'border border-[#e0d9c9] text-[#b3ac9c]'}`}>
              {plateLabel(id, w) || `${w}`}
            </span>
          )
        })}
      </div>
    </div>
  )
}

// Diary: a continuous, scroll-back heatmap of how successful each day was. One
// cell per day, shaded pale→deep olive by diaryScore; weeks stacked newest-first.
const DIARY_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const diaryDow = (iso) => (new Date(iso + 'T00:00:00').getDay() + 6) % 7 // Mon=0..Sun=6
const diaryShade = (s) => s == null ? 'bg-[#eceadd]'
  : s >= 0.85 ? 'bg-[#3d4a32]' : s >= 0.65 ? 'bg-[#6b7a4c]' : s >= 0.45 ? 'bg-[#94a36f]' : s >= 0.25 ? 'bg-[#c2c8a4]' : 'bg-[#e3e1d0]'

function DiaryView({ state, profile, today, onClose }) {
  const [lens, setLens] = useState('overall') // overall | diet | workouts
  const logged = Object.keys(state.days || {}).filter((k) => dayLogged(state.days[k])).sort()
  const firstIso = logged[0] || shiftIso(today, -27)
  const startMon = shiftIso(firstIso, -diaryDow(firstIso)) // back to that week's Monday

  // Every day from startMon → today, then pad the last week out to Sunday.
  const days = []
  for (let cur = startMon; cur <= today; cur = shiftIso(cur, 1)) {
    days.push({ iso: cur, score: diaryScore(state, cur, profile), today: cur === today })
  }
  while (days.length % 7 !== 0) days.push({ iso: shiftIso(startMon, days.length), future: true })
  const weeks = []
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7))
  weeks.reverse() // newest week on top

  const monthOf = (iso) => { const [y, m] = iso.split('-'); return DIARY_MON[+m - 1] + (y !== today.slice(0, 4) ? ` '${y.slice(2)}` : '') }
  const scored = days.filter((d) => d.score != null)
  const avg = scored.length ? Math.round((scored.reduce((a, d) => a + d.score, 0) / scored.length) * 100) : null

  let lastMonth = null
  return createPortal(
    <div className="fixed inset-0 z-50 overflow-y-auto overscroll-none bg-[#f1ede4] sk-takeover-in">
      <div className="mx-auto max-w-xl px-5 pb-16 pt-6">
        <button onClick={onClose} className="mb-4 inline-flex items-center gap-1 text-sm font-medium text-[#6f6a5d]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>Back
        </button>
        <h1 className="font-display text-[24px] font-semibold text-[#23211c]">Diary</h1>
        <p className="mt-1 text-[13px] text-[#8a8474]">How complete each day was — diet, movement and sleep count most.{avg != null ? ` Averaging ${avg}% over ${scored.length} days.` : ''}</p>

        <div className="mt-4 flex gap-1 rounded-full border border-[#e0d9c9] bg-[#fbf9f3] p-1">
          {[['overall', 'Overall'], ['diet', 'Diet'], ['workouts', 'Workouts']].map(([v, l]) => (
            <button key={v} onClick={() => setLens(v)} className={`flex-1 rounded-full px-3 py-1.5 text-[13px] font-medium transition ${lens === v ? 'bg-[#3d4a32] text-[#f4f1e8]' : 'text-[#6f6a5d]'}`}>{l}</button>
          ))}
        </div>

        {scored.length === 0 ? (
          <p className="mt-6 text-[14px] leading-relaxed text-[#8a8474]">No days logged yet. As you complete routines, meals, steps and lifts, each day fills in here.</p>
        ) : (
          <>
            {/* column headers */}
            <div className="mt-5 flex items-center gap-1.5">
              <span className="w-7 shrink-0" />
              <div className="grid flex-1 grid-cols-7 gap-1">
                {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => <span key={i} className="text-center text-[10px] text-[#b3ac9c]">{d}</span>)}
              </div>
            </div>
            <div className="mt-1 space-y-1">
              {weeks.map((wk) => {
                const mlabel = monthOf(wk[0].iso)
                const show = mlabel !== lastMonth ? (lastMonth = mlabel) : ''
                return (
                  <div key={wk[0].iso} className="flex items-center gap-1.5">
                    <span className="w-7 shrink-0 text-right text-[10px] leading-none text-[#a39c8d]">{show}</span>
                    <div className="grid flex-1 grid-cols-7 gap-1">
                      {wk.map((c) => (
                        <div key={c.iso}
                          title={c.future ? '' : `${c.iso}${c.score != null ? ` · ${Math.round(c.score * 100)}%` : ' · no data'}`}
                          className={`aspect-square rounded-[4px] ${c.future ? 'opacity-0' : diaryShade(c.score)} ${c.today ? 'ring-2 ring-[#23211c] ring-offset-1 ring-offset-[#f1ede4]' : ''}`} />
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
            {/* legend */}
            <div className="mt-5 flex items-center justify-end gap-1.5 text-[11px] text-[#a39c8d]">
              <span>Less</span>
              {['bg-[#e3e1d0]', 'bg-[#c2c8a4]', 'bg-[#94a36f]', 'bg-[#6b7a4c]', 'bg-[#3d4a32]'].map((c) => <span key={c} className={`h-3 w-3 rounded-[3px] ${c}`} />)}
              <span>More</span>
            </div>

            {lens === 'diet' && <DietTrends state={state} profile={profile} />}
            {lens === 'workouts' && <WorkoutTrends state={state} />}
          </>
        )}
      </div>
    </div>,
    document.body
  )
}

// ---- diary trend panels (zoomed-in lenses) ----------------------------------
function ChartCard({ title, sub, now, children }) {
  return (
    <div className="mt-6 border-t border-[#e6dfd0] pt-5">
      <div className="mb-2 flex items-baseline justify-between">
        <p className="text-[14px] font-semibold text-[#23211c]">{title}{sub ? <span className="ml-1.5 text-[11px] font-normal text-[#a39c8d]">{sub}</span> : null}</p>
        {now && <span className="text-[12px] text-[#6f6a5d]">latest {now}</span>}
      </div>
      {children}
    </div>
  )
}
// Flexbox bar chart with an optional dashed target line.
function Bars({ data, target, unit }) {
  if (!data.length) return <p className="text-[12px] text-[#8a8474]">No data yet.</p>
  const peak = (Math.max(target || 0, ...data.map((d) => d.value)) || 1) * 1.12
  return (
    <>
      <div className="relative flex h-28 items-end gap-[3px]">
        {target != null && <div className="pointer-events-none absolute inset-x-0 border-t border-dashed border-[#b08a3a]" style={{ bottom: `${(target / peak) * 100}%` }} />}
        {data.map((d, i) => (
          <div key={i} title={`${d.label}: ${d.value}${unit || ''}`} className={`min-w-[4px] flex-1 rounded-t ${d.tone || 'bg-[#3d4a32]'}`} style={{ height: `${Math.max(3, (d.value / peak) * 100)}%` }} />
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-[#a39c8d]">
        <span>{data[0].label}</span>{data.length > 1 && <span>{data.at(-1).label}</span>}
      </div>
    </>
  )
}
// SVG line for a continuous series (bodyweight).
function Sparkline({ points, unit }) {
  if (points.length < 2) return <p className="text-[12px] text-[#8a8474]">Two or more entries needed for a trend.</p>
  const vals = points.map((p) => p.value), min = Math.min(...vals), max = Math.max(...vals), range = max - min || 1
  const W = 320, H = 90, pad = 8
  const xs = points.map((_, i) => pad + (i / (points.length - 1)) * (W - 2 * pad))
  const ys = points.map((p) => pad + (1 - (p.value - min) / range) * (H - 2 * pad))
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${xs[i].toFixed(1)} ${ys[i].toFixed(1)}`).join(' ')
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height: 90 }} preserveAspectRatio="none">
        <path d={path} fill="none" stroke="#3d4a32" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
        {points.map((p, i) => <circle key={i} cx={xs[i]} cy={ys[i]} r="2.5" fill="#3d4a32" />)}
      </svg>
      <div className="mt-1 flex justify-between text-[10px] text-[#a39c8d]">
        <span>{points[0].label} · {points[0].value}{unit}</span><span>{points.at(-1).label} · {points.at(-1).value}{unit}</span>
      </div>
    </>
  )
}
function DietTrends({ state, profile }) {
  const days = Object.keys(state.days || {}).sort()
  const series = []
  for (const d of days) { const day = state.days[d]; if (day?.food?.length) { const t = dayTotals(day); series.push({ date: d, kcal: t.kcal, protein: Math.round(t.protein) }) } }
  const ceiling = calorieTarget(state)?.ceiling || null
  const pT = profile.proteinTarget || PROTEIN_TARGET_DEFAULT
  const weights = (state.weightLog || []).slice().sort((a, b) => a.date.localeCompare(b.date))
  if (!series.length && weights.length < 2) return <p className="mt-6 border-t border-[#e6dfd0] pt-5 text-[13px] text-[#8a8474]">Log meals and weigh-ins to see diet trends.</p>
  const zoneTone = { green: 'bg-[#6b7a4c]', yellow: 'bg-[#c9a227]', red: 'bg-[#b0552a]' }
  const calBars = series.map((s) => ({ label: fmtMD(s.date), value: s.kcal, tone: ceiling ? zoneTone[calorieZone(s.kcal, ceiling)] : 'bg-[#6b7a4c]' }))
  const proBars = series.map((s) => ({ label: fmtMD(s.date), value: s.protein, tone: s.protein >= pT ? 'bg-[#3d4a32]' : 'bg-[#aab884]' }))
  return (
    <div>
      <ChartCard title="Calories" sub={ceiling ? `ceiling ${ceiling}` : ''} now={series.at(-1) ? `${series.at(-1).kcal} cal` : ''}>
        <Bars data={calBars} target={ceiling} unit=" cal" />
      </ChartCard>
      <ChartCard title="Protein" sub={`target ${pT}g`} now={series.at(-1) ? `${series.at(-1).protein}g` : ''}>
        <Bars data={proBars} target={pT} unit="g" />
      </ChartCard>
      <ChartCard title="Bodyweight" now={weights.at(-1) ? `${weights.at(-1).kg} kg` : ''}>
        <Sparkline points={weights.map((w) => ({ label: fmtMD(w.date), value: w.kg }))} unit=" kg" />
      </ChartCard>
    </div>
  )
}
function WorkoutTrends({ state }) {
  const days = Object.keys(state.days || {}).sort()
  const byWeek = {}
  for (const d of days) {
    const s = state.days[d].workout?.session
    if (!s || s.status !== 'done') continue
    let vol = 0
    for (const e of s.exercises || []) for (const st of e.sets || []) if (st.reps) vol += (st.weight || 0) * st.reps
    const wk = shiftIso(d, -diaryDow(d))
    byWeek[wk] = byWeek[wk] || { week: wk, volume: 0, sessions: 0 }
    byWeek[wk].volume += Math.round(vol); byWeek[wk].sessions++
  }
  const weeks = Object.values(byWeek).sort((a, b) => a.week.localeCompare(b.week))
  if (!weeks.length) return <p className="mt-6 border-t border-[#e6dfd0] pt-5 text-[13px] text-[#8a8474]">Complete a session to see workout trends.</p>
  const volBars = weeks.map((w) => ({ label: fmtMD(w.week), value: w.volume }))
  const totalSessions = weeks.reduce((a, w) => a + w.sessions, 0)
  return (
    <div>
      <ChartCard title="Weekly volume" sub="total weight moved" now={`${weeks.at(-1).volume.toLocaleString()} lb`}>
        <Bars data={volBars} unit=" lb" />
      </ChartCard>
      <div className="mt-6 border-t border-[#e6dfd0] pt-5">
        <p className="mb-2 text-[14px] font-semibold text-[#23211c]">Sessions per week</p>
        <div className="flex flex-wrap gap-1.5">
          {weeks.map((w) => <span key={w.week} className="rounded-lg border border-[#e6dfd0] bg-[#fbf9f3] px-2.5 py-1 text-[12px] text-[#4a463c]">{fmtMD(w.week)}: <span className="font-semibold text-[#3d4a32]">{w.sessions}</span></span>)}
        </div>
        <p className="mt-2 text-[12px] text-[#8a8474]">{totalSessions} session{totalSessions > 1 ? 's' : ''} across {weeks.length} week{weeks.length > 1 ? 's' : ''}.</p>
      </div>
    </div>
  )
}

function SuppRow({ s, on, onToggle, onRemove }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <p className="text-[14px] font-semibold text-[#23211c]">{s.name}</p>
        <p className="text-[12px] text-[#8a8474]">{s.slot === 'pm' ? 'Evening' : 'Morning'}{s.withFood ? ' · with food' : ''}{s.custom ? ' · custom' : ''}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {s.custom && <button onClick={() => onRemove(s.id)} aria-label="Remove" className="text-[18px] leading-none text-[#b3ac9c]">×</button>}
        <button onClick={() => onToggle(s.id)} className={`rounded-full px-3 py-1.5 text-[12px] font-medium ${on ? 'bg-[#3d4a32] text-[#f4f1e8]' : 'border border-[#d8d1c2] bg-white text-[#4a463c]'}`}>
          {on ? 'In stack' : 'Add'}
        </button>
      </div>
    </div>
  )
}

/* ---------- coach: authoritative, time + state aware ---------- */
function dietDone(hour, meals) {
  const need = hour < 11 ? ['breakfast'] : hour < 16 ? ['breakfast', 'lunch'] : ['breakfast', 'lunch', 'dinner']
  return need.every((m) => meals[m] != null)
}
function expectedWater(hour, target) {
  if (hour < 11) return Math.round(target * 0.25)
  if (hour < 16) return Math.round(target * 0.5)
  if (hour < 21) return Math.round(target * 0.8)
  return target
}
// Friendly name for tonight's active, for the coach's support line.
function activeName(id) {
  if (id === 'retinoid') return 'Adapalene tonight'
  if (id === 'bha') return 'BHA (salicylic acid) tonight'
  if (id === 'azelaic') return 'Azelaic acid tonight'
  return null
}
// When nothing is urgent, the coach shouldn't just say "on track" or nag protein
// — it rotates a real optimization tip across the levers that actually move the
// needle (strength, cardio/longevity, sleep, diet quality, protein timing),
// varied by the day so it isn't one-note.
function coachTip(state, today, profile) {
  const tips = []
  try {
    const pull = strengthGoalsFor(state, today).find((g) => g.id === 'pull_up')
    if (pull && !pull.achieved && pull.current > 0)
      tips.push({ headline: `${pull.current} of ${pull.target} pull-ups.`, support: 'Add two sets of slow negatives when you train — reps climb fast, and it beats another isolation for your back.' })
  } catch { /* no goals yet */ }
  const cw = cardioMinutesInWindow(state.days || {}, today, 7)
  if (cw < rampTargetMin(state, today)) {
    // Ramp-from-zero: name this week's fair target, keep it steady-state, and never
    // let it displace an overdue Push/Pull/Legs session.
    const rampT = cardioRamp(state, today, { recoveryStrained: recoveryState(state, today, profile).level === 'reduce' })
    tips.push({ headline: rampT.atFull ? 'Build the engine today.' : rampT.headline, support: rampT.guidance })
  }
  tips.push({ headline: 'Protect tonight’s sleep.', support: `Lights out by ${clockGoal(profile.bedGoal)} — sleep is when the fat you're chasing actually burns and the muscle repairs. Miss it and hunger spikes tomorrow.` })
  tips.push({ headline: 'Eat the rainbow today.', support: 'A vegetable or fruit at every meal — the fibre keeps you full on fewer calories and does more for your health than any supplement.' })
  tips.push({ headline: 'Spread your protein.', support: 'Aim for ~30g at each meal instead of loading it all at dinner — even distribution is what actually holds muscle while you cut.' })
  const idx = Math.floor(new Date(today + 'T00:00:00').getTime() / 86400000) % tips.length
  return tips[idx]
}

function buildCoach({ hour, minute, day, profile, skinDue, lastSleep, state, today }) {
  const r = day.routines, w = day.workout
  skinDue = skinDue || { amPending: !r.skincareAM, pmPending: !r.skincarePM, tonightActive: null, shaveDue: false }
  const stepsIn = stepsHit(day, profile.stepTarget), water = day.water || 0, wTarget = profile.waterTarget
  const t = fmtTime(hour, minute)
  const eyebrow = `Today — ${t}`
  const phase = hour < 5 ? 'latenight' : hour < 12 ? 'morning' : hour < 17 ? 'midday' : hour < 21 ? 'evening' : 'night'

  // Diet (protein-first) + training, pulled from the engines so the hero reflects
  // what you've actually logged today.
  const proteinTarget = profile.proteinTarget || PROTEIN_TARGET_DEFAULT
  const pRange = state ? proteinRange(state) : { floor: proteinTarget, preferred: proteinTarget, stretch: proteinTarget }
  const dt = dayTotals(day)
  const ct = state ? calorieTarget(state) : null
  const over = ct && dt.kcal > ct.ceiling
  const trainedToday = w.session?.status === 'done'
  const session0 = state ? buildSession(state, today) : null
  const tcall = state ? decideEveningPriority(state, today, hour, minute) : null
  const move = (c) => ({ eyebrow, headline: c.headline, support: c.support, action: { target: 'movement' } })

  // Protein coached as a range: urgent below the floor, a gentle "one more
  // serving" between floor and preferred, quiet once the target band is hit.
  // Paced to the time of day so mornings don't nag.
  // A concrete "grab this" line from the real pantry, within today's calorie room.
  const comboLine = (targetG) => {
    if (!state) return null
    const loc = defaultLocation(today)
    const combos = proteinGapCombos(state, today, loc, targetG, 2)
    if (!combos.length) return null
    const c = combos[0]
    const alt = combos[1] && combos[1].names !== c.names ? ` Or ${combos[1].names} (+${combos[1].addProtein}g).` : ''
    return `${c.names} → +${c.addProtein}g${c.addKcal ? `, ~${c.addKcal} cal` : ''}.${alt}`
  }
  const proteinNudge = () => {
    if (!dt.count) return null
    const frac = Math.max(0, Math.min(1, (hour - 8) / 13))
    const g = Math.round(dt.protein)
    const floorByNow = pRange.floor * frac
    const gap = Math.round(pRange.preferred - dt.protein)
    // Distribution flag: if protein's already bunched into one meal, spreading is
    // the fix — surface it once there's enough logged to judge fairly.
    const dist = mealProteinDistribution(day, pRange)
    if (dt.protein < floorByNow - 20) {
      const combo = comboLine(pRange.preferred)
      return { eyebrow, headline: `Protein's low — ${g}g, floor is ${pRange.floor}.`,
        support: over
          ? `Keep it lean — a scoop of whey or egg whites (~25g, ~120 cal) without piling on calories. Protein's the priority on a cut.`
          : combo
            ? `You're ${gap > 0 ? `~${gap}g` : 'a bit'} short. ${combo} Protein protects muscle while you lose fat.`
            : `You're ${gap > 0 ? `~${gap}g` : 'a bit'} short. A Greek yogurt + whey, or a chicken serving, closes it — protein protects muscle while you lose fat.`,
        action: { target: 'diet' } }
    }
    if (dist.lopsided && hour >= 15) {
      return { eyebrow, headline: `Spread your protein out.`, support: dist.note, action: { target: 'diet' } }
    }
    if (dt.protein < pRange.preferred * Math.min(1, frac + 0.15) && hour >= 15) {
      const combo = comboLine(pRange.preferred)
      return { eyebrow, headline: `Protein's on track — ${g}g. One more serving.`,
        support: combo
          ? `You're past the floor. ${combo} That lands you in the ${pRange.preferred}–${pRange.stretch}g band that holds muscle best.`
          : `You're past the floor. One lean feeding gets you into the ${pRange.preferred}–${pRange.stretch}g target band that holds muscle best.`,
        action: { target: 'diet' } }
    }
    return null
  }
  const skincareAM = () => {
    const support = skinDue.shaveDue ? (skinDue.shaveOverdue ? `You're past due to shave — do it, then SPF before you leave.` : `Shave today, then SPF before you leave.`)
      : `A few quiet minutes. SPF is the one that protects your progress.`
    return { eyebrow, headline: `Start your morning routine.`, support, action: { target: 'skin' } }
  }
  const skincarePM = () => {
    const an = activeName(skinDue.tonightActive)
    const headline = hour >= 22 ? `It's ${t} — do your evening routine before bed.` : `Your evening skincare routine.`
    return { eyebrow, headline, support: an ? `${an}. After this, the priority is sleep.` : `Keep it gentle and let your skin repair. After this, sleep.`, action: { target: 'skin' } }
  }
  // Supplements ride on a meal — so the morning stack only surfaces once you've
  // actually eaten today, and magnesium surfaces at night. Low priority: it sits
  // below protein/water/training so it never crowds the hero.
  const suppNudge = () => {
    if (!state) return null
    const due = suppsDue(today, state)
    if (hour >= 21 && due.pmPending)
      return { eyebrow, headline: `Take magnesium before bed.`, support: `The last box to tick — it eases you into sleep and helps you recover overnight.`, action: null }
    if (hour < 17 && dt.count && due.amPending) {
      const left = due.amCount - due.amTaken
      return { eyebrow, headline: `Take your morning stack with the meal.`, support: `You've eaten — supplements absorb best with food. ${left} left today.`, action: null }
    }
    return null
  }

  if (phase === 'latenight')
    return { eyebrow, headline: `It's ${t}. Go to bed.`, support: `Nothing good for your goals happens past midnight. Sleep is when fat burns and muscle repairs.`, action: null }

  if (phase === 'morning') {
    if (water < 1) return { eyebrow, headline: `Drink a glass of water. Now.`, support: `Hydrate before anything else — the easiest win of the day.`, action: { target: 'water' } }
    if (!r.skincareAM && skinDue.amPending) return skincareAM()
    if (session0 && session0.dayType !== 'rest' && !trainedToday && !w?.skip)
      return { eyebrow, headline: `Today's a ${session0.label.toLowerCase()} day.`, support: `${session0.emphasisReason || `${session0.reason}`} Save it for this evening — get your steps and protein in first.`, action: { target: 'movement' } }
    const pn = proteinNudge(); if (pn) return pn
    const sleepTargetMin = (profile.sleepTargetHours || 7) * 60
    if (lastSleep && lastSleep.confident && lastSleep.minutes < sleepTargetMin)
      return { eyebrow, headline: `Good start. Keep moving.`, support: `Short night (${fmtDuration(lastSleep.minutes)}) — aim earlier tonight. Steps and water are going; keep at it.`, action: { target: 'movement' } }
    { const sn = suppNudge(); if (sn) return sn }
    { const tip = coachTip(state, today, profile); return { eyebrow, headline: tip.headline, support: tip.support, action: null } }
  }

  if (phase === 'midday') {
    const pn = proteinNudge(); if (pn) return pn
    if (water < expectedWater(hour, wTarget)) return { eyebrow, headline: `You're at ${water} of ${wTarget} glasses. Drink up.`, support: `Behind on water for midday. Get a glass in before you forget.`, action: { target: 'water' } }
    if (tcall && (tcall.focus === 'train' || tcall.focus === 'both')) return move(tcall)
    if (!stepsIn) return { eyebrow, headline: `Your 10k isn't in yet. Get on your feet.`, support: `Ten minutes of walking now beats cramming it after dark. Mark it done once you've hit it.`, action: { target: 'movement' } }
    { const sn = suppNudge(); if (sn) return sn }
    { const tip = coachTip(state, today, profile); return { eyebrow, headline: tip.headline, support: tip.support, action: null } }
  }

  // evening + night (17–24): movement decision comes from the engine.
  if (tcall && (tcall.focus === 'train' || tcall.focus === 'both')) return move(tcall)
  const pn = proteinNudge(); if (pn) return pn
  if (tcall && tcall.focus === 'walk') return move(tcall)
  if (over) return { eyebrow, headline: `You're over your calorie ceiling.`, support: `Stop eating for tonight — no treats, no "just one more". The deficit is the whole game.`, action: { target: 'diet' } }
  if (water < wTarget && hour < 22) return { eyebrow, headline: `Finish your water — ${water} of ${wTarget}.`, support: `Don't go to bed short on hydration. Knock out the rest now.`, action: { target: 'water' } }
  if (!r.skincarePM && skinDue.pmPending) return skincarePM()
  { const sn = suppNudge(); if (sn) return sn }
  if (hour >= 21) return { eyebrow, headline: `That's a full day. Be in bed soon.`, support: `Recovery is non-negotiable. Weigh in first thing tomorrow — we track the trend, not the noise.`, action: null }
  { const tip = coachTip(state, today, profile); return { eyebrow, headline: tip.headline, support: tip.support, action: null } }
}
function fmtTime(h, m) { const ap = h < 12 ? 'AM' : 'PM'; const hr = ((h + 11) % 12) + 1; return `${hr}:${String(m).padStart(2, '0')} ${ap}` }

/* ---------- UI atoms ---------- */
function Chip({ on, disabled, onClick, children, hint, small }) {
  const pad = small ? 'px-3 py-1.5 text-[13px]' : 'px-4 py-2.5 text-sm'
  if (disabled) return <span className={`rounded-full border border-[#e8e2d4] bg-[#f4f1ea] ${pad} text-[#c1baa9]`}>{children}{hint ? ` · ${hint}` : ''}</span>
  return (
    <button onClick={onClick}
      className={`rounded-full font-medium transition active:scale-95 ${pad} ${
        on ? 'bg-[#3d4a32] text-[#f4f1e8]' : 'border border-[#e0d9c9] bg-[#f3efe6] text-[#4a463c] hover:bg-[#ebe6da]'
      }`}>{children}</button>
  )
}
// A small circular progress ring (0–1) — used for the Diet tile's protein fill,
// which never flips to a binary "done", just fills as the day goes.
function ProgressRing({ value }) {
  const r = 7, c = 2 * Math.PI * r, pct = Math.max(0, Math.min(1, value || 0))
  return (
    <span className="grid h-8 w-8 place-items-center">
      <svg width="20" height="20" viewBox="0 0 18 18" className="-rotate-90">
        <circle cx="9" cy="9" r={r} fill="none" stroke="#e0d9c9" strokeWidth="2.5" />
        <circle cx="9" cy="9" r={r} fill="none" stroke="#3d4a32" strokeWidth="2.5" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - pct)} />
      </svg>
    </span>
  )
}
function RoundBtn({ onClick, children }) {
  return <button onClick={onClick} className="flex h-12 w-12 items-center justify-center rounded-full border border-[#d8d1c2] bg-white text-2xl text-[#3d4a32] active:scale-95">{children}</button>
}
function Field({ label, children }) {
  return <div className="flex items-center gap-3"><span className="w-28 text-[13px] text-[#6f6a5d]">{label}</span>{children}</div>
}
// Dedicated bodyweight focal card near the top of the dashboard: latest weight,
// trend vs last entry, one-tap log/update, and the trend chart once there's data.
// Adaptive deficit coach: reads the smoothed fat-loss trend vs the pace needed for
// December, stays noise-aware (won't react to water/creatine), and offers a one-tap
// calorie adjustment when the trend genuinely drifts.
function DeficitCard({ state, today, onApply }) {
  const c = deficitCoach(state, today)
  if (!c || c.status === 'no-weight') return null // WeightCard already prompts for weight
  const tone = c.status === 'behind' ? 'border-[#e7d4b6] bg-[#f7ecd6]'
    : c.status === 'too-fast' ? 'border-[#dcae73] bg-[#fbf1e1]'
    : c.status === 'on-track' || c.status === 'at-goal' ? 'border-[#cdd6b8] bg-[#eef0e6]'
    : 'border-[#e6dfd0] bg-[#fbf9f3]'
  const sign = (kgWk) => `${kgWk >= 0 ? '−' : '+'}${Math.abs(kgWk).toFixed(2)}` // weight change: losing shows −
  return (
    <section className={`mt-4 rounded-2xl border ${tone} px-4 py-3.5`}>
      <p className="text-[11px] uppercase tracking-[0.18em] text-[#7d8a5f]">Deficit coach</p>
      <p className="mt-1 text-[15px] font-semibold text-[#23211c]">{c.headline}</p>
      <p className="mt-1 text-[13px] leading-snug text-[#5b574c]">{c.detail}</p>
      {c.loss != null && c.needWk != null && (
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-[#6f6a5d]">
          <span>Trend <span className="font-semibold text-[#23211c]">{sign(c.loss)} kg/wk</span>{c.spanDays ? <span className="text-[#a39c8d]"> · {c.spanDays}d</span> : null}</span>
          <span>Need <span className="font-semibold text-[#23211c]">−{c.needWk.toFixed(2)} kg/wk</span></span>
          {c.ceiling ? <span>Ceiling <span className="font-semibold text-[#23211c]">{c.ceiling}</span></span> : null}
        </div>
      )}
      {c.adjust && (
        <button onClick={() => onApply({ deficit: c.adjust.deficit })}
          className="mt-3 rounded-full bg-[#3d4a32] px-4 py-1.5 text-[13px] font-semibold text-[#f4f1e8] active:scale-95">
          {c.adjust.dir === 'down' ? `Tighten ${c.adjust.deltaCal} cal → ${c.adjust.newCeiling} ceiling` : `Add ${c.adjust.deltaCal} cal → ${c.adjust.newCeiling} ceiling`}
        </button>
      )}
    </section>
  )
}

// A small glanceable preview of today's session before you commit to starting:
// the day, the week's intent, time/count, and the main lifts you'll hit.
function SessionPreview({ session, estMin, onStart }) {
  if (!session?.exercises?.length) return null
  const bigLifts = session.exercises.filter((e) => e.role === 'compound').slice(0, 3).map((e) => e.name)
  const lifts = (bigLifts.length ? bigLifts : session.exercises.slice(0, 3).map((e) => e.name))
  const extra = Math.max(0, session.exercises.length - lifts.length)
  const focus = session.emphasis ? labelForEmphasis(session.emphasis) : null
  return (
    <section className="mt-3 rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] p-4 shadow-[0_2px_10px_-8px_rgba(60,55,40,0.35)]">
      <div className="flex items-center justify-between">
        <p className="text-[11px] uppercase tracking-[0.18em] text-[#a39c8d]">Today's session</p>
        {session.effort && <span className="rounded-full bg-[#eef0e6] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#3d4a32]">{session.effort.short}</span>}
      </div>
      <div className="mt-1 flex items-baseline justify-between gap-2">
        <p className="font-display text-[18px] font-semibold text-[#23211c]">{session.label} day</p>
        <span className="shrink-0 text-[12px] text-[#8a8474]">{session.exercises.length} moves{estMin ? ` · ~${estMin} min` : ''}</span>
      </div>
      <p className="mt-1.5 text-[13px] leading-snug text-[#6b6857]">{lifts.join(' · ')}{extra ? ` · +${extra} more` : ''}</p>
      {focus && <p className="mt-0.5 text-[12px] text-[#9aa581]">Extra focus: {focus}</p>}
      {session.reason && <p className="mt-1.5 border-t border-[#efe9db] pt-1.5 text-[12px] leading-snug text-[#8a8474]">{session.reason}</p>}
      <button onClick={onStart} className="mt-3 w-full rounded-full bg-[#3d4a32] px-6 py-3 text-[14px] font-semibold text-[#f4f1e8] active:scale-[0.99]">Start {session.label.toLowerCase()} session</button>
    </section>
  )
}
// Human label for an emphasis body-part key (mirrors the trainer's labelFor).
function labelForEmphasis(part) {
  return { 'side-delts': 'side delts', 'rear-delts': 'rear delts', 'lower-back': 'lower back', lats: 'lats / back width' }[part] || part
}

// Bodyweight logger. `embedded` drops the outer card chrome and opens straight
// into the input (used from the "Weigh in" focus card, where the user has
// already signalled intent). Commit is an explicit Save button + Enter — NOT
// blur-only, which was unreliable on mobile number keypads (no return key), the
// reason weigh-ins couldn't be logged.
function WeightCard({ weightLog, today, day, onSave, embedded }) {
  const sorted = [...(weightLog || [])].sort((a, b) => a.date.localeCompare(b.date))
  const latest = sorted.at(-1)
  const prev = sorted.length >= 2 ? sorted.at(-2) : null
  const loggedToday = latest?.date === today
  const delta = latest && prev ? Math.round((latest.kg - prev.kg) * 10) / 10 : null
  const prefill = () => String(day.weight ?? latest?.kg ?? '')
  const [editing, setEditing] = useState(!!embedded)
  const [val, setVal] = useState(embedded ? prefill() : '')
  const n = Number(val)
  const canSave = val.trim() !== '' && Number.isFinite(n) && n > 0 && n < 400
  const commit = () => { if (!canSave) return; onSave(Math.round(n * 10) / 10); if (!embedded) setEditing(false) }
  const startEdit = () => { setVal(prefill()); setEditing(true) }

  const header = (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-[11px] uppercase tracking-[0.18em] text-[#a39c8d]">Bodyweight</p>
        <p className="font-display leading-tight text-[#23211c]">
          {latest
            ? <span className="text-[24px] font-semibold">{latest.kg}<span className="text-[14px] font-normal text-[#8a8474]"> kg</span></span>
            : <span className="text-[16px] text-[#8a8474]">Not logged yet</span>}
          {delta != null && (
            <span className={`ml-2 text-[12px] font-medium ${delta < 0 ? 'text-[#5b6745]' : delta > 0 ? 'text-[#b0552a]' : 'text-[#8a8474]'}`}>
              {delta > 0 ? '+' : ''}{delta} kg
            </span>
          )}
          {loggedToday && <span className="ml-2 text-[11px] text-[#8a8474]">logged today</span>}
        </p>
      </div>
      {!editing && (
        <button onClick={startEdit}
          className={`shrink-0 rounded-full px-3.5 py-1.5 text-[12px] font-semibold transition active:scale-[0.97] ${
            loggedToday ? 'border border-[#d8d1c2] text-[#4a463c] hover:bg-[#f3efe6]' : 'bg-[#3d4a32] text-[#f4f1e8] pulse-attention'}`}>
          {loggedToday ? 'Update' : 'Log today'}
        </button>
      )}
    </div>
  )
  const editor = editing && (
    <div className="mt-3 flex items-center gap-2">
      <input type="number" inputMode="decimal" step="0.1" value={val} placeholder="kg" autoFocus={!!embedded}
        onChange={(e) => setVal(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') commit() }}
        className="w-24 rounded-xl border border-[#ddd5c5] bg-white px-3 py-1.5 text-sm text-[#23211c] outline-none focus:border-[#3d4a32]" />
      <span className="text-[13px] text-[#8a8474]">kg</span>
      <button onClick={commit} disabled={!canSave}
        className="rounded-full bg-[#3d4a32] px-4 py-1.5 text-[13px] font-semibold text-[#f4f1e8] transition active:scale-[0.97] disabled:opacity-40">Save</button>
      {!embedded && <button onClick={() => setEditing(false)} className="ml-auto text-[13px] text-[#8a8474]">Cancel</button>}
    </div>
  )

  if (embedded) return <div>{header}{editor}</div>
  return (
    <section className="mt-4 rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] px-4 py-3">
      {header}{editor}
    </section>
  )
}

// The weight graph: raw weigh-ins + a smoothed trend, overlaid with two
// reference trajectories (needed-for-goal and deficit-predicted) so you can see
// at a glance whether you're ahead of, on, or behind the pace you should be at.
// variant 'compact' (dashboard) is terse; 'full' (Coach's Review) adds the
// legend, axis, and an ahead/behind status read.
const TL_COLORS = { actual: '#b3ac9c', trend: '#3d4a32', needed: '#b0552a', predicted: '#7d8a5f' }
function WeightTimeline({ state, today, variant = 'compact' }) {
  const tl = buildWeightTimeline(state, today)
  if (!tl.ok) return null
  const full = variant === 'full'
  const st = tl.status || {}
  const verdictCopy = (v, aheadKg) => {
    const mag = Math.abs(aheadKg)
    if (v === 'ahead') return `${mag} kg ahead`
    if (v === 'behind') return `${mag} kg behind`
    return 'right on it'
  }
  const verdictCls = (v) => v === 'ahead' ? 'text-[#3d4a32]' : v === 'behind' ? 'text-[#b0552a]' : 'text-[#6f6a5d]'

  return (
    <div>
      {full && (st.needed || st.predicted) && (
        <div className="mb-3 flex flex-wrap gap-2">
          {st.needed && (
            <span className="rounded-xl border border-[#e6dfd0] bg-[#fbf9f3] px-3 py-1.5 text-[12px]">
              <span className="text-[#8a8474]">Goal pace </span>
              <span className={`font-semibold ${verdictCls(st.needed.verdict)}`}>{verdictCopy(st.needed.verdict, st.needed.aheadKg)}</span>
            </span>
          )}
          {st.predicted && (
            <span className="rounded-xl border border-[#e6dfd0] bg-[#fbf9f3] px-3 py-1.5 text-[12px]">
              <span className="text-[#8a8474]">Deficit plan </span>
              <span className={`font-semibold ${verdictCls(st.predicted.verdict)}`}>{verdictCopy(st.predicted.verdict, st.predicted.aheadKg)}</span>
            </span>
          )}
        </div>
      )}
      <ResponsiveContainer width="100%" height={full ? 230 : 140}>
        <LineChart data={tl.rows} margin={{ top: 6, right: 10, bottom: 0, left: full ? -16 : -24 }}>
          <XAxis dataKey="date" tick={{ fill: '#a39c8d', fontSize: 10 }} tickFormatter={(d) => d.slice(5)} axisLine={{ stroke: '#e0d9c9' }} tickLine={false} minTickGap={full ? 24 : 16} />
          <YAxis domain={['auto', 'auto']} tick={{ fill: '#a39c8d', fontSize: 10 }} width={full ? 34 : 32} axisLine={false} tickLine={false} tickFormatter={(v) => Math.round(v)} />
          <Tooltip contentStyle={{ background: '#23291f', border: 'none', borderRadius: 12, color: '#f4f1e8', fontSize: 12 }}
            formatter={(v, name) => [v != null ? `${v} kg` : '—', TL_LABELS[name] || name]} labelFormatter={(d) => d} />
          {tl.series.needed && <Line type="monotone" dataKey="needed" stroke={TL_COLORS.needed} strokeWidth={1.75} strokeDasharray="5 4" dot={false} connectNulls isAnimationActive={false} />}
          {tl.series.predicted && <Line type="monotone" dataKey="predicted" stroke={TL_COLORS.predicted} strokeWidth={1.5} strokeDasharray="2 3" dot={false} connectNulls isAnimationActive={false} />}
          <Line type="monotone" dataKey="actual" stroke={TL_COLORS.actual} strokeWidth={1.25} dot={{ r: 2.5, fill: TL_COLORS.actual }} connectNulls={false} isAnimationActive={false} />
          <Line type="monotone" dataKey="trend" stroke={TL_COLORS.trend} strokeWidth={2.75} dot={false} connectNulls isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
      <div className="mt-2 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[10px] text-[#8a8474]">
        <LegendDot color={TL_COLORS.trend} label="Trend" solid />
        <LegendDot color={TL_COLORS.actual} label="Actual" solid />
        {tl.series.needed && <LegendDot color={TL_COLORS.needed} label="Needed for goal" />}
        {tl.series.predicted && <LegendDot color={TL_COLORS.predicted} label="Deficit plan" />}
      </div>
    </div>
  )
}
const TL_LABELS = { actual: 'Actual', trend: 'Trend', needed: 'Needed for goal', predicted: 'Deficit plan' }
function LegendDot({ color, label, solid }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-block h-0 w-4 border-t-2" style={{ borderColor: color, borderStyle: solid ? 'solid' : 'dashed' }} />
      {label}
    </span>
  )
}
/* ---------- goals: your personal outcomes, quantified, in words ---------- */
const shiftIso = (iso, delta) => {
  const [y, m, d] = iso.split('-').map(Number)
  const nd = new Date(new Date(y, m - 1, d).getTime() + delta * 86400000)
  const p = (n) => String(n).padStart(2, '0')
  return `${nd.getFullYear()}-${p(nd.getMonth() + 1)}-${p(nd.getDate())}`
}
function countLastN(days, today, n, pred) {
  let c = 0
  for (let i = 0; i < n; i++) { const d = days[shiftIso(today, -i)]; if (d && pred(d)) c++ }
  return c
}

const ratio10 = (count, fullAt) => Math.max(0, Math.min(10, Math.round((count / fullAt) * 10)))
function bodyFatScore(log, today) {
  if (!log.length) return 0
  const daysSince = Math.floor((Date.parse(today) - Date.parse(log[log.length - 1].date)) / 86400000)
  if (daysSince <= 14) return 10
  if (daysSince <= 28) return 6
  return 3
}

// Diet adherence over the last 14 days: per logged day, share of meals on plan.
// Only days with at least one logged meal count. null if nothing logged.
function dietScore(state, today) {
  const days = state.days || {}
  let sum = 0, n = 0
  for (let i = 0; i < 14; i++) {
    const d = days[shiftIso(today, -i)]
    const meals = d?.meals
    if (!meals) continue
    const logged = ['breakfast', 'lunch', 'dinner'].filter((m) => meals[m] === 'on' || meals[m] === 'off')
    if (!logged.length) continue
    const onPlan = logged.filter((m) => meals[m] === 'on').length
    sum += (onPlan / logged.length) * 10
    n++
  }
  if (!n) return null
  return Math.round(sum / n)
}

// Movement over the last 14 days: a real (non-Rest) workout scores full; else
// steps prorated against the daily target. Averaged over days present. null if none.
function moveScore(state, today, profile) {
  const days = state.days || {}
  const stepTarget = profile.stepTarget || 10000
  let sum = 0, n = 0
  for (let i = 0; i < 14; i++) {
    const d = days[shiftIso(today, -i)]
    if (!d) continue
    const trained = d.workout?.did && d.workout.type !== 'Rest'
    sum += trained ? 10 : (stepsHit(d, stepTarget) ? 10 : 0)
    n++
  }
  if (!n) return null
  return Math.round(sum / n)
}

// A circular /10 progress ring with the value + label stacked in the center.
// The arc starts empty and fills to its value on mount (CSS transition).
function ScoreRing({ score, label }) {
  const size = 60, stroke = 5, r = (size - stroke) / 2, c = 2 * Math.PI * r
  const has = score != null
  const frac = has ? Math.max(0, Math.min(1, score / 10)) : 0
  const [mounted, setMounted] = useState(false)
  useEffect(() => { const id = requestAnimationFrame(() => setMounted(true)); return () => cancelAnimationFrame(id) }, [])
  return (
    <div className="flex flex-col items-center">
      <div className="relative" style={{ width: size, height: size }}>
        <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#3a4230" strokeWidth={stroke} />
          {has && (
            <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#aebb8f" strokeWidth={stroke}
              strokeLinecap="round" strokeDasharray={c} strokeDashoffset={mounted ? c * (1 - frac) : c} className="score-ring-arc" />
          )}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className={`font-display text-[17px] font-semibold leading-none ${has ? 'text-[#f4f1e8]' : 'text-[#7d8666]'}`}>{has ? score : '–'}</span>
          <span className="mt-0.5 text-[9px] uppercase tracking-wide leading-none text-[#9aa581]">{label}</span>
        </div>
      </div>
    </div>
  )
}

// ---- consistent pillar scoring: rolling 7-day adherence (incl. today) --------
// Each pillar is a per-day quality in [0,1], averaged over the last 7 days that
// actually have data — so partial app history doesn't tank the score, and all
// pillars share the same window. null until there's a logged day.
const skinQ = (d) => ((d.routines?.skincareAM ? 1 : 0) + (d.routines?.skincarePM ? 1 : 0)) / 2
const hairQ = (d) => ((d.routines?.haircareAM ? 1 : 0) + (d.routines?.haircarePM ? 1 : 0)) / 2
const moveQ = (d, profile) => {
  const trained = (d.workout?.did && d.workout.type !== 'Rest') || d.workout?.session?.status === 'done'
  return trained ? 1 : (stepsHit(d, profile.stepTarget || 10000) ? 1 : 0)
}
const dayLogged = (d) => !!(d && (d.routines?.skincareAM || d.routines?.skincarePM || d.routines?.haircareAM || d.routines?.haircarePM || d.workout?.did || (d.food && d.food.length) || d.steps || d.stepsDone || d.stepsSkip || d.water))
function pillar(days, today, quality) {
  let sum = 0, cnt = 0
  for (let i = 0; i < 7; i++) {
    const d = days[shiftIso(today, -i)]
    if (!dayLogged(d)) continue
    sum += quality(d); cnt++
  }
  return cnt ? Math.round((sum / cnt) * 10) : null
}
// Diet pillar: daily protein/calorie score averaged over food-logged days (7d).
function dietPillar(state, today, proteinTarget) {
  const days = state.days || {}
  let sum = 0, cnt = 0
  for (let i = 0; i < 7; i++) {
    const iso = shiftIso(today, -i)
    if (!(days[iso]?.food?.length)) continue
    const s = foodScore(state, iso, proteinTarget)
    if (s != null) { sum += s; cnt++ }
  }
  return cnt ? Math.round(sum / cnt) : null
}

// A single day's overall "success" 0..1 across everything tracked — skin, hair,
// movement (steps/lifts), diet, water, supplements, and sleep when recorded.
// Returns null when the day has no activity at all, so the diary shows a blank
// cell (no data) rather than a zero (tracked but nothing done).
function diaryScore(state, iso, profile) {
  const d = state.days?.[iso]
  if (!dayLogged(d)) return null
  // Diet, movement and sleep are the body-composition drivers → weighted 3×;
  // skin, hair, water and supplements are supporting habits → weighted 1×.
  const parts = [
    { v: skinQ(d), w: 1 },
    { v: hairQ(d), w: 1 },
    { v: moveQ(d, profile), w: 3 },
    { v: d.food?.length ? (foodScore(state, iso, profile.proteinTarget || PROTEIN_TARGET_DEFAULT) ?? 0) / 10 : 0, w: 3 },
    { v: Math.min(1, (d.water || 0) / (profile.waterTarget || 8)), w: 1 },
  ]
  const due = suppsDue(iso, state)
  const supTotal = due.amCount + due.pmCount
  if (supTotal > 0) parts.push({ v: (due.amTaken + due.pmTaken) / supTotal, w: 1 })
  const mins = d.sleep?.minutes
  if (mins) parts.push({ v: Math.min(1, mins / ((profile.sleepTargetHours || 7) * 60)), w: 3 })
  const wsum = parts.reduce((a, p) => a + p.w, 0)
  const avg = parts.reduce((a, p) => a + p.v * p.w, 0) / wsum
  return Math.max(0, Math.min(1, avg))
}

// One line in today's thread: a status glyph, the label + a one-line sub, and a
// chevron. Locked areas (skin/hair outside their window) render disabled with a
// padlock. Everything else is a button that routes on tap.
function TodayRow({ a, active, onTap }) {
  const urgent = a.attn === 'urgent', attention = a.attn === 'attention'
  if (a.locked) {
    return (
      <div aria-disabled="true" className="flex items-center gap-3 rounded-2xl border border-[#e6dfd0] bg-[#f1ede4] px-4 py-3 opacity-70">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-[#e0d9c9] bg-[#efece3]">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#b3ac9c" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold text-[#9c968a]">{a.label}</span>
          <span className="block text-[12px] leading-snug text-[#b3ac9c]">{a.sub}</span>
        </span>
      </div>
    )
  }
  const shell = active
    ? 'border-[#3d4a32] bg-[#eef0e6]'
    : urgent ? 'border-[#3d4a32] bg-[#e8ede0] pulse-attention'
    : attention ? 'border-[#aebb8f] bg-[#eef0e6]'
    : 'border-[#e6dfd0] bg-[#fbf9f3] hover:bg-[#f3efe6]'
  return (
    <button onClick={onTap} className={`flex items-center gap-3 rounded-2xl border px-4 py-3 text-left transition active:scale-[0.99] ${shell}`}>
      <span className="shrink-0">
        {a.done ? (
          <span className="grid h-8 w-8 place-items-center rounded-full bg-[#3d4a32]">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#f4f1e8" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
          </span>
        ) : a.progress != null ? (
          <ProgressRing value={a.progress} />
        ) : (
          <span className={`grid h-8 w-8 place-items-center rounded-full border-2 ${urgent || attention ? 'border-[#7d8a5f]' : 'border-[#d8d1c2]'}`} />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="text-[14px] font-semibold text-[#23211c]">{a.label}</span>
          {(urgent || attention) && (
            <span className={`rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider ${urgent ? 'bg-[#3d4a32] text-[#f4f1e8]' : 'bg-[#dfe6cf] text-[#3d4a32]'}`}>Now</span>
          )}
        </span>
        <span className="mt-0.5 block text-[12px] leading-snug text-[#8a8474]">{a.sub}</span>
      </span>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#b8b2a2" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d="m9 18 6-6-6-6" /></svg>
    </button>
  )
}

// One journey row: a level badge, focus line, progress bar and the next unlock.
function JourneyRow({ j, onOpen }) {
  return (
    <button onClick={onOpen} className="flex items-center gap-3.5 rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] px-4 py-3.5 text-left shadow-[0_2px_10px_-8px_rgba(60,55,40,0.35)] active:scale-[0.99]">
      <div className="grid h-12 w-12 shrink-0 place-items-center rounded-[14px] bg-[#23291f] text-center leading-none">
        <span className="text-[8px] uppercase tracking-[0.12em] text-[#9aa581]">Lvl</span>
        <span className="mt-1 font-display text-[19px] font-semibold text-[#f4f1e8]">{j.level}</span>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="text-[15px] font-semibold text-[#23211c]">{j.name}</p>
          {j.locked && <span className="rounded-full bg-[#eef0e6] px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[#7d8a5f]">Build the habit</span>}
        </div>
        <p className="mt-0.5 text-[12px] leading-snug text-[#8a8474]">{j.focus}</p>
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#e5e0d2]">
          <div className="h-full rounded-full bg-[#3d4a32]" style={{ width: `${j.pct}%` }} />
        </div>
        <p className="mt-1.5 text-[11px] leading-snug text-[#9aa581]">{j.nextLine}</p>
      </div>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#b8b2a2" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d="m9 18 6-6-6-6" /></svg>
    </button>
  )
}

// Small inline glyphs for the journey-page tool rows.
const TI = {
  skin: <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2s6 6 6 11a6 6 0 0 1-12 0c0-5 6-11 6-11z" /></svg>,
  products: <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="6" y="9" width="12" height="12" rx="2" /><path d="M9 9V5a3 3 0 0 1 6 0v4" /></svg>,
  supps: <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10.5 20.5 3.5 13.5a5 5 0 0 1 7-7l7 7a5 5 0 0 1-7 7z" /><path d="m8.5 8.5 7 7" /></svg>,
  bodyfat: <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 3v18h18" /><path d="m19 9-5 5-4-4-3 3" /></svg>,
  lifts: <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9V6a2 2 0 0 1 2-2 2 2 0 0 1 2 2v12a2 2 0 0 0 2 2 2 2 0 0 0 2-2V6a2 2 0 0 1 2-2 2 2 0 0 1 2 2v3" /><path d="M3 10v4M21 10v4" /></svg>,
  recipes: <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 2h13l5 5v15H3z" /><path d="M16 2v5h5M8 13h8M8 17h8M8 9h2" /></svg>,
  groceries: <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 3h2l2.4 12.3a1 1 0 0 0 1 .8h9.7a1 1 0 0 0 1-.8L22 7H6" /><circle cx="9" cy="20" r="1" /><circle cx="18" cy="20" r="1" /></svg>,
  photos: <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-5-5L5 21" /></svg>,
  sleep: <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>,
}

// Build the tool list a journey page shows. Each entry triggers a home-level
// overlay (they stack above the page), so this is where the moved-off tools live.
function journeyTools(key, h) {
  if (key === 'skin') return [
    { label: 'Start today’s routine', sub: h.skinSlot === 'pm' ? 'Evening steps' : 'Morning steps', icon: TI.skin, onTap: h.onStartSkin },
    { label: 'Manage products', sub: 'What you own drives the plan', icon: TI.products, onTap: h.onProducts },
    { label: 'Supplements', sub: 'Need-based, not just spend', icon: TI.supps, onTap: h.onSupps },
  ]
  if (key === 'lean') return [
    { label: h.latestBf ? 'Re-estimate body fat' : 'Estimate body fat', sub: 'Tape-measure consensus', icon: TI.bodyfat, onTap: h.onEstimate },
    { label: 'Your lifts', sub: 'Goals and personal records', icon: TI.lifts, onTap: h.onLifts },
    { label: 'Progress photos', sub: 'Track the change · make a before/after', icon: TI.photos, onTap: h.onPhotos },
    { label: 'Recipes', sub: 'High-protein, built for you', icon: TI.recipes, onTap: h.onRecipes },
    { label: 'Groceries', sub: h.low ? `${h.low} running low` : 'Pantry and shopping list', icon: TI.groceries, onTap: h.onGroceries },
  ]
  if (key === 'sleep') return [
    { label: 'Correct last night', sub: 'Fix bed and wake times', icon: TI.sleep, onTap: h.onSleep },
  ]
  return []
}

function GoalsSection({ state, profile, today, onOpenJourney, onEstimate }) {
  const log = state.bodyFatLog || []
  const latest = log[log.length - 1]
  const target = profile.bodyFatTarget || 12
  const journeys = journeysFor(state, today, profile)

  return (
    <section className="mt-6">
      <h2 className="mb-3 font-display text-xl font-semibold text-[#23211c]">Your journeys</h2>
      <div className="flex flex-col gap-2.5">
        {journeys.map((j) => <JourneyRow key={j.key} j={j} onOpen={() => onOpenJourney(j.key)} />)}
      </div>

      {/* Body fat + supplements — quick log actions */}
      <div className="mt-3 flex items-center justify-between gap-3 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-4">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-[#23211c]">Body fat {latest ? `${latest.pct}%` : '—'}<span className="font-normal text-[#8a8474]"> · {target}% goal</span></p>
          <p className="text-[12px] text-[#8a8474]">{latest ? 'Re-estimate to keep the trend honest' : 'Estimate your body fat to place the goal'}</p>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <button onClick={onEstimate} className="rounded-full bg-[#3d4a32] px-3.5 py-1.5 text-[12px] font-semibold text-[#f4f1e8] active:scale-95">
            {latest ? 'Re-estimate' : 'Estimate BF'}
          </button>
        </div>
      </div>
    </section>
  )
}

// "23:30" → "11:30 PM" for the coach nudge copy.
function clockGoal(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '23:30')
  if (!m) return hhmm
  let h = Number(m[1]); const ap = h < 12 ? 'AM' : 'PM'; h = ((h + 11) % 12) + 1
  return `${h}:${m[2]} ${ap}`
}

// Compact corrector for last night's sleep. Two time inputs + an interruptions
// stepper. Computes minutes from the bed/wake times, handling the overnight
// crossover (bed 23:40 + wake 07:30 ≈ 7h50m). Writes a manual override.
function SleepModal({ current, onClose, onSave }) {
  const toHHMM = (ms) => { if (ms == null) return ''; const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}` }
  const [bed, setBed] = useState(() => toHHMM(current?.start) || '23:30')
  const [wake, setWake] = useState(() => toHHMM(current?.end) || '07:30')
  const [wakeups, setWakeups] = useState(() => current?.interruptions?.length || 0)
  const [quality, setQuality] = useState(() => current?.userQualityRating ?? null)

  // Build epoch ms for bed (last night) and wake (this morning), handling crossover.
  const buildTimes = () => {
    const [bh, bm] = bed.split(':').map(Number)
    const [wh, wm] = wake.split(':').map(Number)
    const now = new Date()
    const wakeD = new Date(now.getFullYear(), now.getMonth(), now.getDate(), wh, wm, 0, 0)
    // Bedtime is the same calendar day as wake unless it's a later clock time
    // (e.g. bed 23:30, wake 07:30) → bedtime belongs to the previous day.
    const bedSameDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), bh, bm, 0, 0)
    const start = bh * 60 + bm > wh * 60 + wm ? bedSameDay.getTime() - 86400000 : bedSameDay.getTime()
    return { start, end: wakeD.getTime() }
  }
  const { start, end } = buildTimes()
  const minutes = Math.max(0, Math.min(720, Math.round((end - start) / 60000)))

  const save = () => {
    const interruptions = Array.from({ length: wakeups }, () => ({ at: null, minutes: 0 }))
    onSave({ start, end, minutes, interruptions, source: 'manual', confident: true, userQualityRating: quality })
  }

  // Portal to <body> so `fixed` pins to the viewport, not the transformed dashboard
  // wrapper — otherwise (from a scrolled page) the modal opens off-screen and the
  // Edit button looks like it does nothing.
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-3 sm:items-center fade-in" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl bg-[#f4f1ea] p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <h3 className="font-display text-2xl font-semibold text-[#23211c]">Last night’s sleep</h3>
            <p className="mt-1 text-[13px] text-[#8a8474]">We estimate this from when you put the app down. Correct it if it’s off.</p>
          </div>
          <button onClick={onClose} className="text-2xl leading-none text-[#a39c8d]">×</button>
        </div>

        <div className="mt-4 space-y-3">
          <div className="flex items-center justify-between">
            <label className="text-sm font-medium text-[#23211c]">Went to bed</label>
            <input type="time" value={bed} onChange={(e) => setBed(e.target.value)}
              className="rounded-xl border border-[#ddd5c5] bg-white px-3 py-2 text-[#23211c] outline-none focus:border-[#3d4a32]" />
          </div>
          <div className="flex items-center justify-between">
            <label className="text-sm font-medium text-[#23211c]">Woke up</label>
            <input type="time" value={wake} onChange={(e) => setWake(e.target.value)}
              className="rounded-xl border border-[#ddd5c5] bg-white px-3 py-2 text-[#23211c] outline-none focus:border-[#3d4a32]" />
          </div>
          <div className="flex items-center justify-between">
            <label className="text-sm font-medium text-[#23211c]">Wake-ups</label>
            <div className="flex items-center gap-3">
              <button onClick={() => setWakeups((n) => Math.max(0, n - 1))} className="flex h-8 w-8 items-center justify-center rounded-full border border-[#d8d1c2] bg-white text-lg text-[#3d4a32]">−</button>
              <span className="w-4 text-center font-display text-lg font-semibold text-[#23211c]">{wakeups}</span>
              <button onClick={() => setWakeups((n) => n + 1)} className="flex h-8 w-8 items-center justify-center rounded-full border border-[#d8d1c2] bg-white text-lg text-[#3d4a32]">+</button>
            </div>
          </div>
        </div>

        <div className="mt-4">
          <div className="flex items-center justify-between">
            <label className="text-sm font-medium text-[#23211c]">How rested? <span className="font-normal text-[#8a8474]">(optional)</span></label>
            {quality != null && <button onClick={() => setQuality(null)} className="text-[12px] text-[#a39c8d]">clear</button>}
          </div>
          <div className="mt-2 flex gap-1">
            {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
              <button key={n} onClick={() => setQuality(n)}
                className={`h-8 flex-1 rounded-lg text-[12px] font-semibold ${quality === n ? 'bg-[#3d4a32] text-[#f4f1e8]' : 'border border-[#ddd5c5] bg-white text-[#6b6857]'}`}>{n}</button>
            ))}
          </div>
          <p className="mt-1 text-[11px] text-[#a39c8d]">Your felt quality anchors the score — a restless 6 won't read as a 10 just because the hours looked fine.</p>
        </div>

        <div className="mt-4 rounded-2xl bg-[#23291f] px-5 py-4 text-center">
          <p className="text-[11px] uppercase tracking-[0.2em] text-[#9aa581]">That’s</p>
          <p className="font-display text-3xl font-semibold text-[#f4f1e8]">{fmtDuration(minutes)}</p>
        </div>

        <div className="mt-4 flex gap-2">
          <button onClick={onClose} className="flex-1 rounded-full border border-[#d8d1c2] bg-white py-2.5 text-sm font-medium text-[#4a463c]">Cancel</button>
          <button onClick={save} className="flex-1 rounded-full bg-[#3d4a32] py-2.5 text-sm font-semibold text-[#f4f1e8] active:scale-95">Save</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function fmtMD(iso) {
  const [, m, d] = iso.split('-').map(Number)
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${months[m - 1]} ${d}`
}
function fmtFull(iso) {
  const [y, m, d] = iso.split('-').map(Number)
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${months[m - 1]} ${d}, ${y}`
}

/* ---------- rewards: streak-based, leisure/time-off, non-food ---------- */
const REWARDS = [
  { days: 3, title: 'An episode, guilt-free', detail: 'Watch your show tonight — earned.' },
  { days: 7, title: 'A movie night', detail: 'A proper movie, zero guilt.' },
  { days: 14, title: 'Sleep in', detail: 'A slow morning, no alarm.' },
  { days: 21, title: 'A gaming evening', detail: 'A full evening off the clock.' },
  { days: 30, title: 'A complete rest day', detail: 'A whole day off. You earned every bit.' },
]
function strongDay(d, profile) {
  if (!d) return false
  const r = d.routines || {}, w = d.workout || {}
  const skin = r.skincareAM && r.skincarePM
  const water = (d.water || 0) >= (profile.waterTarget || 8)
  const trained = (w.did && w.type !== 'Rest') || w.session?.status === 'done'
  const move = trained || stepsHit(d, profile.stepTarget || 10000)
  const diet = (d.food?.length || 0) > 0 // logged your food today (new model)
  return skin && water && move && diet
}
function currentStreak(days, today, profile) {
  let n = 0
  for (let i = strongDay(days[today], profile) ? 0 : 1; ; i++) {
    if (strongDay(days[shiftIso(today, -i)], profile)) n++; else break
  }
  return n
}
function dayGaps(d, profile) {
  const r = (d && d.routines) || {}, w = (d && d.workout) || {}
  const gaps = []
  if (!(r.skincareAM && r.skincarePM)) gaps.push('skincare')
  if (!((d?.water || 0) >= (profile.waterTarget || 8))) gaps.push('water')
  const trained = (w.did && w.type !== 'Rest') || w.session?.status === 'done'
  if (!(trained || stepsHit(d, profile.stepTarget || 10000))) gaps.push('movement')
  if (!((d?.food?.length || 0) > 0)) gaps.push('log your food')
  return gaps
}

function RewardsSummary({ state, profile, today, onOpen }) {
  const days = state.days || {}
  const streak = currentStreak(days, today, profile)
  const claimed = state.rewardsClaimed || {}
  const claimable = REWARDS.filter((rw) => streak >= rw.days && !claimed[rw.days])
  const next = REWARDS.find((rw) => streak < rw.days)
  const sub = claimable.length
    ? `${claimable.length} reward${claimable.length > 1 ? 's' : ''} ready to claim`
    : next ? `Next: ${next.title} in ${next.days - streak} day${next.days - streak === 1 ? '' : 's'}`
      : 'All rewards claimed'
  return (
    <button onClick={onOpen} className="mt-4 flex w-full items-center justify-between gap-3 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-5 text-left shadow-[0_2px_10px_-6px_rgba(60,55,40,0.25)] active:scale-[0.99]">
      <div className="min-w-0">
        <h2 className="font-display text-xl font-semibold text-[#23211c]">Rewards</h2>
        <p className="mt-0.5 text-[13px] text-[#8a8474]">{streak > 0 ? `${streak}-day streak · ` : ''}{sub}</p>
      </div>
      <span className={`shrink-0 ${claimable.length ? 'text-[#3d4a32]' : 'text-[#a39c8d]'}`}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
      </span>
    </button>
  )
}

function RewardsSection({ state, profile, today, onClaim }) {
  const days = state.days || {}
  const streak = currentStreak(days, today, profile)
  const todayD = days[today]
  const todayStrong = strongDay(todayD, profile)
  const gaps = dayGaps(todayD, profile)
  const claimed = state.rewardsClaimed || {}

  return (
    <section className="mt-4 rounded-3xl border border-[#e6dfd0] bg-[#fbf9f3] p-5 shadow-[0_2px_10px_-6px_rgba(60,55,40,0.25)]">
      <div className="flex items-baseline justify-between">
        <h2 className="font-display text-xl font-semibold text-[#23211c]">Rewards</h2>
        <span className="text-[14px] font-semibold text-[#3d4a32]">{streak > 0 ? `${streak}-day streak` : 'No streak yet'}</span>
      </div>
      <p className="mt-0.5 text-[12px] text-[#8a8474]">Strong days in a row unlock these. One off-day resets the streak — that’s the deal.</p>

      <div className="mt-3 rounded-2xl bg-[#23291f] px-4 py-3 text-[13px] text-[#cfccba]">
        {todayStrong
          ? <p><span className="font-semibold text-[#f4f1e8]">Today’s locked in.</span> Your streak lives another day.</p>
          : <p>To keep the streak alive today: <span className="font-semibold text-[#f4f1e8]">{gaps.join(', ') || 'finish your day'}</span>.</p>}
      </div>

      <ul className="mt-4">
        {REWARDS.map((rw, i) => {
          const unlocked = streak >= rw.days
          const when = claimed[rw.days]
          return (
            <li key={rw.days} className={`flex items-center justify-between gap-3 py-3 ${i ? 'border-t border-[#ece6da]' : ''}`}>
              <div className="min-w-0">
                <p className={`text-[14px] font-semibold ${unlocked ? 'text-[#23211c]' : 'text-[#a39c8d]'}`}>{rw.title}</p>
                <p className="text-[12px] text-[#8a8474]">{rw.detail} · {rw.days}-day streak</p>
              </div>
              <div className="shrink-0">
                {when ? (
                  <span className="text-[12px] text-[#5b6745]">Claimed {fmtMD(when)}</span>
                ) : unlocked ? (
                  <button onClick={() => onClaim(rw.days)} className="rounded-full bg-[#3d4a32] px-4 py-1.5 text-[13px] font-medium text-[#f4f1e8] active:scale-95">Claim</button>
                ) : (
                  <span className="text-[12px] text-[#a39c8d]">{rw.days - streak} day{rw.days - streak === 1 ? '' : 's'} to go</span>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

// Header button → opens the backup sheet. Warns (amber) when a backup is overdue.
function BackupButton({ pending, lastBackup, onOpen }) {
  const warn = pending || !lastBackup || Date.now() - lastBackup > 7 * 86400000
  return (
    <button onClick={onOpen}
      className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium uppercase tracking-wider transition active:scale-95 ${warn ? 'border-[#e7c4a6] bg-[#f7ecd6] text-[#a85b1e]' : 'border-[#cfd6bd] bg-[#eef0e6] text-[#3d4a32]'}`}>
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5" /><path d="M12 15V3" /></svg>
      <span>Backup</span>
    </button>
  )
}

// Backup sheet: export the whole state to Files, or import a backup to restore.
function BackupSheet({ lastBackup, pending, onExport, onImport, onClose }) {
  const fileRef = useRef(null)
  const ago = (t) => {
    if (!t) return 'never'
    const s = Math.round((Date.now() - t) / 1000)
    if (s < 60) return 'just now'
    if (s < 3600) return `${Math.floor(s / 60)}m ago`
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`
    return `${Math.floor(s / 86400)}d ago`
  }
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 px-4 pb-4 fade-in" onClick={onClose}>
      <div className="w-full max-w-sm rounded-3xl bg-[#fbf9f3] p-5 shadow-[0_24px_60px_-20px_rgba(35,41,31,0.6)]" onClick={(e) => e.stopPropagation()}>
        <p className="font-display text-[19px] font-semibold text-[#23211c]">Back up your data</p>
        <p className="mt-1 text-[13px] leading-snug text-[#6f6a5d]">Everything lives on this device. Export a copy to <span className="font-medium">Files (iCloud Drive)</span> so a lost or wiped phone never costs you your progress.</p>
        <p className="mt-2 text-[12px] text-[#8a8474]">Last backup: <span className={!lastBackup || pending ? 'font-medium text-[#a85b1e]' : ''}>{ago(lastBackup)}</span>{pending && lastBackup ? ' · changes since' : ''}</p>

        <button onClick={onExport} className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-[#3d4a32] px-6 py-3 text-[15px] font-semibold text-[#f4f1e8] active:scale-[0.99]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></svg>
          Export — Save to Files
        </button>
        <button onClick={() => fileRef.current?.click()} className="mt-2 flex w-full items-center justify-center gap-2 rounded-full border border-[#d8d1c2] bg-[#f3efe6] px-6 py-3 text-[15px] font-semibold text-[#4a463c] active:scale-[0.99]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 21V9" /><path d="m7 14 5-5 5 5" /><path d="M5 3h14" /></svg>
          Import — Restore from a file
        </button>
        <input ref={fileRef} type="file" accept="application/json,.json" className="hidden"
          onChange={async (e) => { const f = e.target.files?.[0]; if (f) onImport(await f.text()); e.target.value = '' }} />
        <button onClick={onClose} className="mt-2 w-full py-2 text-[13px] text-[#8a8474]">Close</button>
      </div>
    </div>,
    document.body
  )
}
function SyncIndicator({ status }) {
  // Syncing → spinning arrows. Unsynced → amber alert. Synced → constant check.
  if (status === 'syncing') {
    return (
      <span title="Syncing…" style={{ color: '#3d4a32' }}>
        <svg className="animate-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" /></svg>
      </span>
    )
  }
  if (status === 'unsynced') {
    return (
      <span title="Not synced — changes are saved on this device only" style={{ color: '#b9742f' }} className="flex items-center gap-1">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 9v4" /><path d="M12 17h.01" /></svg>
        <span className="text-[10px] font-medium uppercase tracking-wider">Unsynced</span>
      </span>
    )
  }
  return (
    <span title="All changes synced" style={{ color: '#3d4a32' }} className="flex items-center gap-1">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="m8.5 12.3 2.3 2.3 4.7-5" /></svg>
      <span className="text-[10px] font-medium uppercase tracking-wider">Synced</span>
    </span>
  )
}
function Centered({ children }) { return <div className="flex min-h-screen items-center justify-center px-6 text-center text-[#8a8474]">{children}</div> }
function prettyToday(iso) {
  const [y, m, d] = iso.split('-').map(Number)
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${months[m - 1]} ${d} · ${y}`
}
