/* ---------- recipe library + weekly meal plan (pure) ------------------------
 * The homemade recipe library, built around the owner's weekly Target haul in
 * North Quincy. Each recipe is SELF-CONTAINED: per-serving macros plus a
 * structured ingredient list (qty + unit) and cooking instructions, so the UI
 * can preview it, scale it to a fractional serving, and log it as ONE diary
 * entry (the aggregate recipe — never its ingredients separately, so nothing
 * is double-counted).
 *
 * Macros are estimates for one serving until verified against labels. Logging a
 * recipe drops a single scaled food entry; the normal food logger can still
 * adjust it afterwards. Planned meals (the weekly rotation) are suggestions —
 * they are NOT in the day's food log and so never count toward totals until the
 * owner actually logs one (consumed ≠ planned).
 *
 * Custom recipes, edits to seeded ones, hidden seeded ones, and favorites all
 * live on the profile (profile.customMeals / hiddenMeals / favoriteMeals) so
 * they survive the server merge. Seeding is idempotent: the seeded library is a
 * constant, custom recipes are a separate map merged by id.
 *
 * Pure: data + helpers, no imports.
 * -------------------------------------------------------------------------- */

// ----- ingredient helper: { name, qty, unit, note } --------------------------
// qty is the numeric amount for ONE serving (null for "to taste" items that do
// not scale, e.g. seasoning). unit is 'g' | 'ml' | '' (whole counts like eggs).
const ing = (name, qty, unit = 'g', note = '') => ({ name, qty, unit, note })

// ----- the seeded recipe library --------------------------------------------
// category = the slot it belongs to in the library grouping; slots = every slot
// it may fill in the weekly plan. Per-serving macros. Kept recipes (yogurt_snack,
// chicken_wrap, sweetgreen) retain their original single-letter ids so an older
// saved meal plan that references them still resolves.
export const MEAL_LIBRARY = {
  // --- Breakfast ---
  berry_chia_oats: {
    id: 'berry_chia_oats', name: 'Berry Chia Oats & Eggs', category: 'breakfast',
    slots: ['breakfast'], servings: 1, timeMin: 12, timeKind: 'cook', estimate: true,
    kcal: 565, protein: 32, carbs: 64, fat: 21, fiber: 11, sugar: 17,
    ingredients: [
      ing('Rolled oats', 60, 'g', 'dry'), ing('Fortified 2% milk', 200, 'ml'),
      ing('Blueberries', 65, 'g'), ing('Chia seeds', 10, 'g'), ing('Whole eggs', 2, ''),
    ],
    steps: [
      'Simmer oats in milk for 5–7 minutes.',
      'Stir in blueberries and chia seeds.',
      'Scramble the eggs separately in a nonstick pan and serve alongside.',
    ],
  },

  // --- Snacks ---
  greek_yogurt_crunch: {
    id: 'greek_yogurt_crunch', name: 'Greek Yogurt Crunch Bowl', category: 'snack',
    slots: ['snack'], servings: 1, timeMin: 3, timeKind: 'prep', estimate: true,
    kcal: 435, protein: 34, carbs: 40, fat: 19, fiber: 5, sugar: 24,
    ingredients: [
      ing('Plain nonfat Greek yogurt', 250, 'g'), ing('Pumpkin seeds', 15, 'g'),
      ing('Walnuts', 15, 'g'), ing('Banana', 1, '', 'medium'),
    ],
    steps: [
      'Combine the yogurt with the sliced banana.',
      'Top with pumpkin seeds and walnuts.',
    ],
    variants: [
      { id: 'kiwi', name: 'with kiwi instead of banana', swap: 'Swap the banana for 1 kiwi.',
        kcal: 370, protein: 33, carbs: 23, fat: 19, fiber: 4, sugar: 16 },
    ],
  },
  // Kept from the old A–G set (office / quick days). Original id 'D'.
  D: {
    id: 'D', name: 'Yogurt Snack (Oikos)', category: 'snack',
    slots: ['snack'], servings: 1, timeMin: 2, timeKind: 'prep', estimate: true,
    kcal: 225, protein: 16, carbs: 35, fat: 1, fiber: 3, sugar: 20,
    ingredients: [ing('Oikos Triple Zero yogurt', 1, '', 'cup'), ing('Banana', 1, '', 'medium')],
    steps: ['Slice the banana into the yogurt.'],
  },

  // --- Lunch ---
  chicken_broccoli_rice: {
    id: 'chicken_broccoli_rice', name: 'Chicken & Broccoli Rice Bowl', category: 'lunch',
    slots: ['lunch', 'dinner'], servings: 1, timeMin: 25, timeKind: 'cook', estimate: true,
    kcal: 535, protein: 51, carbs: 56, fat: 11, fiber: 6, sugar: 2,
    ingredients: [
      ing('Cooked chicken breast', 140, 'g'), ing('Cooked rice', 160, 'g'),
      ing('Broccoli', 150, 'g'), ing('Olive oil', 5, 'g'),
    ],
    steps: [
      'Season and pan-sear the chicken in the olive oil.',
      'Steam the broccoli.',
      'Serve the chicken and broccoli over the cooked rice.',
    ],
  },
  chicken_black_bean: {
    id: 'chicken_black_bean', name: 'Chicken & Black Bean Bowl', category: 'lunch',
    slots: ['lunch', 'dinner'], servings: 1, timeMin: 25, timeKind: 'cook', estimate: true,
    kcal: 555, protein: 54, carbs: 58, fat: 11, fiber: 12, sugar: 2,
    ingredients: [
      ing('Cooked chicken breast', 130, 'g'), ing('Cooked black beans', 100, 'g', 'drained'),
      ing('Cooked rice', 100, 'g'), ing('Broccoli', 75, 'g'), ing('Spinach', 25, 'g'),
      ing('Olive oil', 5, 'g'),
    ],
    steps: [
      'Pan-sear the seasoned chicken.',
      'Add the broccoli, black beans and spinach to warm through.',
      'Serve over the rice.',
    ],
  },
  // Kept from the old A–G set. Original id 'E'.
  E: {
    id: 'E', name: 'Chicken Wrap', category: 'lunch',
    slots: ['lunch', 'dinner'], servings: 1, timeMin: 10, timeKind: 'prep', estimate: true,
    kcal: 460, protein: 52, carbs: 33, fat: 11, fiber: 4, sugar: 3,
    ingredients: [
      ing('Cooked chicken breast', 150, 'g'), ing('Whole-wheat wrap', 1, ''),
      ing('Lettuce', null, '', 'to taste'), ing('Tomatoes', null, '', 'to taste'),
      ing('Sauce', null, '', 'measured'),
    ],
    steps: ['Fill the wrap with chicken, lettuce and tomato.', 'Add measured sauce and roll.'],
  },

  // --- Dinner ---
  beef_sweet_potato: {
    id: 'beef_sweet_potato', name: 'Beef & Sweet Potato Skillet', category: 'dinner',
    slots: ['dinner', 'lunch'], servings: 1, timeMin: 25, timeKind: 'cook', estimate: true,
    kcal: 495, protein: 37, carbs: 49, fat: 18, fiber: 9, sugar: 15,
    ingredients: [
      ing('Cooked 93% lean ground beef', 110, 'g'), ing('Cooked sweet potato', 220, 'g'),
      ing('Spinach', 100, 'g'), ing('Olive oil', 5, 'g'),
    ],
    steps: [
      'Dice and microwave the sweet potato until tender.',
      'Brown the ground beef in the olive oil.',
      'Combine with the potato and wilt in the spinach.',
    ],
  },
  beef_black_bean_rice: {
    id: 'beef_black_bean_rice', name: 'Lean Beef & Black Bean Rice Bowl', category: 'dinner',
    slots: ['dinner', 'lunch'], servings: 1, timeMin: 20, timeKind: 'cook', estimate: true,
    kcal: 585, protein: 42, carbs: 64, fat: 18, fiber: 8, sugar: 1,
    ingredients: [
      ing('Cooked 93% lean ground beef', 110, 'g'), ing('Cooked rice', 160, 'g'),
      ing('Cooked black beans', 70, 'g', 'drained'), ing('Spinach', 50, 'g'), ing('Olive oil', 5, 'g'),
    ],
    steps: [
      'Brown the seasoned ground beef.',
      'Add the black beans and spinach.',
      'Serve over the rice.',
    ],
  },
  roasted_chicken_sweet_potato: {
    id: 'roasted_chicken_sweet_potato', name: 'Roasted Chicken & Sweet Potatoes', category: 'dinner',
    slots: ['dinner', 'lunch'], servings: 1, timeMin: 30, timeKind: 'cook', estimate: true,
    kcal: 525, protein: 51, carbs: 56, fat: 11, fiber: 12, sugar: 16,
    ingredients: [
      ing('Cooked chicken breast', 140, 'g'), ing('Cooked sweet potato', 220, 'g'),
      ing('Broccoli', 150, 'g'), ing('Olive oil', 5, 'g'),
    ],
    steps: [
      'Roast seasoned, diced sweet potato at 425°F.',
      'Add the chicken and broccoli and roast until cooked through.',
    ],
  },
  garlic_chicken_spinach: {
    id: 'garlic_chicken_spinach', name: 'Garlic Chicken & Spinach Skillet', category: 'dinner',
    slots: ['dinner', 'lunch'], servings: 1, timeMin: 25, timeKind: 'cook', estimate: true,
    kcal: 540, protein: 51, carbs: 56, fat: 11, fiber: 3, sugar: 1,
    ingredients: [
      ing('Cooked chicken breast', 140, 'g'), ing('Cooked rice', 180, 'g'),
      ing('Spinach', 50, 'g'), ing('Broccoli', 50, 'g'), ing('Olive oil', 5, 'g'),
    ],
    steps: [
      'Pan-sear the chicken with garlic powder and olive oil.',
      'Add the broccoli and spinach.',
      'Serve over the rice.',
    ],
  },
  chicken_egg_fried_rice: {
    id: 'chicken_egg_fried_rice', name: 'Chicken & Egg Fried Rice', category: 'dinner',
    slots: ['dinner', 'lunch'], servings: 1, timeMin: 15, timeKind: 'cook', estimate: true,
    kcal: 540, protein: 48, carbs: 52, fat: 15, fiber: 5, sugar: 2,
    ingredients: [
      ing('Cooked chicken breast', 110, 'g'), ing('Cooked rice', 150, 'g'),
      ing('Whole egg', 1, ''), ing('Broccoli', 100, 'g'), ing('Spinach', 50, 'g'), ing('Olive oil', 5, 'g'),
    ],
    steps: [
      'Stir-fry the broccoli in the olive oil.',
      'Scramble in the egg, then add the chicken, rice and spinach.',
      'Toss until heated through.',
    ],
  },

  // Kept from the old A–G set (restaurant / office day). Original id 'G'.
  G: {
    id: 'G', name: 'Sweetgreen Hot Honey Chicken', category: 'lunch',
    slots: ['lunch', 'dinner'], servings: 1, timeMin: 0, timeKind: 'prep',
    estimate: true, customizable: true,
    kcal: 700, protein: 45, carbs: 60, fat: 30, fiber: 8, sugar: 12,
    ingredients: [ing('Hot Honey Chicken bowl', null, '', 'base, chicken, toppings, dressing')],
    steps: ['Order it. Edit the macros against your actual bowl.'],
    note: 'Restaurant meal — estimate only. Refine the portions against your real order.',
  },
}

export const MEAL_LIST = Object.values(MEAL_LIBRARY)
export const SLOTS = ['breakfast', 'lunch', 'snack', 'dinner']
export const SLOT_LABEL = { breakfast: 'Breakfast', lunch: 'Lunch', snack: 'Snack', dinner: 'Dinner' }
// Library grouping order (snack last).
export const CATEGORY_ORDER = ['breakfast', 'lunch', 'dinner', 'snack']
// Fractional servings the UI offers.
export const SERVING_OPTIONS = [0.5, 1, 1.5, 2]

// Default 7-day rotation (weekday 0=Sun..6=Sat). Breakfast + snack recur; the
// lunch/dinner rotation follows the owner's suggested week.
export const WEEKLY_MEAL_PLAN_DEFAULT = {
  1: { breakfast: 'berry_chia_oats', lunch: 'chicken_broccoli_rice', snack: 'greek_yogurt_crunch', dinner: 'beef_sweet_potato' },
  2: { breakfast: 'berry_chia_oats', lunch: 'chicken_broccoli_rice', snack: 'greek_yogurt_crunch', dinner: 'roasted_chicken_sweet_potato' },
  3: { breakfast: 'berry_chia_oats', lunch: 'chicken_black_bean', snack: 'greek_yogurt_crunch', dinner: 'beef_black_bean_rice' },
  4: { breakfast: 'berry_chia_oats', lunch: 'chicken_broccoli_rice', snack: 'greek_yogurt_crunch', dinner: 'garlic_chicken_spinach' },
  5: { breakfast: 'berry_chia_oats', lunch: 'chicken_black_bean', snack: 'greek_yogurt_crunch', dinner: 'beef_sweet_potato' },
  6: { breakfast: 'berry_chia_oats', lunch: 'roasted_chicken_sweet_potato', snack: 'greek_yogurt_crunch', dinner: 'chicken_egg_fried_rice' },
  0: { breakfast: 'berry_chia_oats', lunch: 'chicken_broccoli_rice', snack: 'greek_yogurt_crunch', dinner: 'chicken_black_bean' },
}

// Which grocery-catalog items each seeded recipe needs (ids match groceries.js).
// Custom recipes contribute nothing to the auto shopping list. Sweetgreen buys nothing.
export const MEAL_GROCERIES = {
  berry_chia_oats: ['rolled_oats', 'whole_milk', 'blueberries', 'chia_seeds', 'egg'],
  greek_yogurt_crunch: ['fage_total_0', 'pumpkin_seeds', 'walnuts', 'banana'],
  D: ['oikos_triple_zero', 'banana'],
  chicken_broccoli_rice: ['chicken_breast', 'white_rice', 'broccoli', 'olive_oil'],
  chicken_black_bean: ['chicken_breast', 'black_beans', 'white_rice', 'broccoli', 'spinach', 'olive_oil'],
  E: ['chicken_breast', 'whole_wheat_wrap', 'romaine_lettuce', 'tomato'],
  beef_sweet_potato: ['lean_beef_93', 'sweet_potato', 'spinach', 'olive_oil'],
  beef_black_bean_rice: ['lean_beef_93', 'white_rice', 'black_beans', 'spinach', 'olive_oil'],
  roasted_chicken_sweet_potato: ['chicken_breast', 'sweet_potato', 'broccoli', 'olive_oil'],
  garlic_chicken_spinach: ['chicken_breast', 'white_rice', 'spinach', 'broccoli', 'olive_oil'],
  chicken_egg_fried_rice: ['chicken_breast', 'white_rice', 'egg', 'broccoli', 'spinach', 'olive_oil'],
  G: [],
}

// ----- profile-backed library (seeded ∪ custom ∖ hidden) ---------------------
// A recipe present in BOTH seeded and custom is the custom one (an edit override).
export function allMealsMap(profile) {
  const hidden = new Set(profile?.hiddenMeals || [])
  const map = {}
  for (const [id, m] of Object.entries(MEAL_LIBRARY)) if (!hidden.has(id)) map[id] = m
  for (const [id, m] of Object.entries(profile?.customMeals || {})) map[id] = m
  return map
}
export function allMeals(profile) { return Object.values(allMealsMap(profile)) }
export const mealById = (id, profile) => allMealsMap(profile)[id] || MEAL_LIBRARY[id] || null

export const isFavorite = (profile, id) => (profile?.favoriteMeals || []).includes(id)
export function toggleFavorite(profile, id) {
  const cur = profile?.favoriteMeals || []
  return cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
}

// ----- serving scaling -------------------------------------------------------
const r0 = (n) => Math.round(n)
const r1 = (n) => Math.round(n * 10) / 10
// Grams/ml round to whole; whole-count items keep up to one decimal.
const scaleQty = (qty, unit, s) => qty == null ? null : (unit === 'g' || unit === 'ml' ? r0(qty * s) : r1(qty * s))

// Scaled macros + ingredient quantities for a serving multiple. A per-ingredient
// `overrides` map ({ index: qty }) lets the UI customize individual amounts; an
// overridden ingredient's qty is used AS-IS (already the amount the user wants).
export function scaleMeal(meal, servings = 1, overrides = null) {
  const s = Number(servings) || 1
  const macros = {
    kcal: r0((meal.kcal || 0) * s), protein: r0((meal.protein || 0) * s),
    carbs: r0((meal.carbs || 0) * s), fat: r0((meal.fat || 0) * s),
    fiber: r0((meal.fiber || 0) * s), sugar: r0((meal.sugar || 0) * s),
  }
  const ingredients = (meal.ingredients || []).map((it, i) => {
    const ov = overrides && overrides[i] != null ? Number(overrides[i]) : null
    return { ...it, qty: ov != null ? ov : scaleQty(it.qty, it.unit, s) }
  })
  return { ...macros, ingredients, servings: s }
}

// Format an ingredient line for display, e.g. "140 g cooked chicken breast".
export function ingredientLine(it) {
  const amt = it.qty == null ? '' : it.unit === '' ? `${it.qty}×` : `${it.qty} ${it.unit}`
  const parts = [amt, it.name].filter(Boolean)
  let line = parts.join(' ')
  if (it.note) line += ` (${it.note})`
  return line
}

// ----- logging ---------------------------------------------------------------
// Build a single scaled diary food entry from a recipe. ONE entry per log — the
// aggregate recipe, not its ingredients — so daily totals never double-count.
export function mealEntry(meal, slot, ts, servings = 1) {
  const s = Number(servings) || 1
  const m = scaleMeal(meal, s)
  const label = s === 1 ? meal.name : `${meal.name} (${s}×)`
  return {
    id: `meal_${meal.id}`, name: label, meal: slot, ts: ts || Date.now(),
    kcal: m.kcal, protein: m.protein, carbs: m.carbs, fat: m.fat, fiber: m.fiber, sugar: m.sugar,
    provisional: !!meal.estimate, fromPlan: true, recipeId: meal.id, servings: s,
  }
}

// ----- custom recipe CRUD (pure; App applies the returned maps via setState) --
const slug = (name) => (name || 'recipe').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 32) || 'recipe'
export function makeCustomId(name, profile) {
  const base = `c_${slug(name)}`
  const taken = allMealsMap(profile)
  if (!taken[base]) return base
  let i = 2; while (taken[`${base}_${i}`]) i++
  return `${base}_${i}`
}
// Normalize a user-entered recipe into the library shape. Macros/qty coerced to numbers.
export function normalizeRecipe(input, id) {
  const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d }
  return {
    id, name: (input.name || 'Untitled recipe').trim(), category: input.category || 'lunch',
    slots: input.slots && input.slots.length ? input.slots : [input.category || 'lunch'],
    servings: 1, timeMin: num(input.timeMin, 0), timeKind: input.timeKind || 'cook',
    kcal: num(input.kcal), protein: num(input.protein), carbs: num(input.carbs),
    fat: num(input.fat), fiber: num(input.fiber), sugar: num(input.sugar),
    ingredients: (input.ingredients || []).filter((it) => it && (it.name || '').trim()).map((it) => ({
      name: it.name.trim(), qty: it.qty === '' || it.qty == null ? null : num(it.qty, null),
      unit: it.unit || '', note: it.note || '',
    })),
    steps: (input.steps || []).map((x) => (x || '').trim()).filter(Boolean),
    estimate: input.estimate !== false, custom: true,
    updatedAt: Date.now(), createdAt: input.createdAt || Date.now(),
  }
}
// Returns { customMeals, hiddenMeals } to merge onto the profile when removing a
// recipe: a custom recipe is dropped; a seeded one is hidden (recoverable).
export function removeMealPatch(profile, id) {
  const custom = { ...(profile?.customMeals || {}) }
  const hidden = new Set(profile?.hiddenMeals || [])
  if (custom[id]) delete custom[id]
  else if (MEAL_LIBRARY[id]) hidden.add(id)
  return { customMeals: custom, hiddenMeals: [...hidden] }
}

export function planFor(profile) {
  return { ...WEEKLY_MEAL_PLAN_DEFAULT, ...(profile?.mealPlan || {}) }
}

// The planned meals for an ISO date, as [{ slot, meal }] in slot order.
export function mealPlanForDate(profile, iso) {
  const wd = new Date(iso + 'T00:00:00').getDay()
  const day = planFor(profile)[wd] || {}
  const byId = allMealsMap(profile)
  return SLOTS.map((slot) => ({ slot, meal: byId[day[slot]] || null })).filter((r) => r.meal)
}

// Computed totals for a planned day — the honest sum, not a claim. Returns the
// macro totals plus whether each target is actually met (computed, not asserted).
export function planDayTotals(profile, iso, targets) {
  const rows = mealPlanForDate(profile, iso)
  const t = { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 }
  for (const { meal } of rows) {
    t.kcal += meal.kcal || 0; t.protein += meal.protein || 0; t.carbs += meal.carbs || 0
    t.fat += meal.fat || 0; t.fiber += meal.fiber || 0
  }
  const r = (n) => Math.round(n)
  const totals = { kcal: r(t.kcal), protein: r(t.protein), carbs: r(t.carbs), fat: r(t.fat), fiber: r(t.fiber) }
  const meets = targets ? {
    protein: totals.protein >= targets.protein,
    kcalInRange: totals.kcal >= (targets.kcalMin || targets.kcal - 100) && totals.kcal <= (targets.kcalMax || targets.kcal + 50),
    fiber: totals.fiber >= (targets.fiberMin || 25),
  } : null
  return { rows, totals, meets, estimate: true }
}

const p2 = (n) => String(n).padStart(2, '0')
const isoOf = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`

// Grocery items the plan needs over `days` days from startIso, as
// [{ groceryId, servings }] — servings = how many planned meals use that item.
export function weeklyGroceryPlan(profile, startIso, days = 7) {
  const counts = {}
  const d0 = new Date(startIso + 'T00:00:00')
  for (let i = 0; i < days; i++) {
    const iso = isoOf(new Date(d0.getTime() + i * 86400000))
    for (const { meal } of mealPlanForDate(profile, iso)) {
      for (const g of (MEAL_GROCERIES[meal.id] || [])) counts[g] = (counts[g] || 0) + 1
    }
  }
  return Object.entries(counts).map(([groceryId, servings]) => ({ groceryId, servings })).sort((a, b) => b.servings - a.servings)
}

// Recently-consumed recipe ids across the last `days` days of food logs, most
// recent first (deduped). Drives the library's "Recently consumed" row.
export function recentRecipeIds(state, todayIso, days = 14) {
  const out = []
  const seen = new Set()
  const d0 = new Date(todayIso + 'T00:00:00')
  for (let i = 0; i <= days; i++) {
    const iso = isoOf(new Date(d0.getTime() - i * 86400000))
    const food = state?.days?.[iso]?.food || []
    for (let j = food.length - 1; j >= 0; j--) {
      const rid = food[j].recipeId
      if (rid && !seen.has(rid)) { seen.add(rid); out.push(rid) }
    }
  }
  return out
}
