/* Tests for the recipe library (src/meals.js). Run with: npm test.
 * Verifies serving scaling, single-entry logging (no ingredient double-count),
 * idempotent seeding, custom CRUD purity, favorites, and plan/grocery wiring.
 */
import {
  MEAL_LIBRARY, MEAL_LIST, SERVING_OPTIONS, scaleMeal, ingredientLine, mealEntry,
  allMeals, allMealsMap, mealById, isFavorite, toggleFavorite, makeCustomId,
  normalizeRecipe, removeMealPatch, planDayTotals, mealPlanForDate,
  weeklyGroceryPlan, recentRecipeIds, MEAL_GROCERIES,
} from '../src/meals.js'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  FAIL:', m) } }
const eq = (a, b, m) => ok(a === b, `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`)

const CHKN = MEAL_LIBRARY.chicken_broccoli_rice // 535/51/56/11, 140g chicken, 5g oil, 2 "whole" none

// 1. seeded library shape
eq(MEAL_LIST.length >= 12, true, 'library has at least 12 recipes')
ok(MEAL_LIBRARY.berry_chia_oats && MEAL_LIBRARY.greek_yogurt_crunch, 'new breakfast+snack present')
ok(MEAL_LIBRARY.G && MEAL_LIBRARY.E && MEAL_LIBRARY.D, 'kept favorites (G/E/D) present')
ok(!MEAL_LIBRARY.A && !MEAL_LIBRARY.B && !MEAL_LIBRARY.C && !MEAL_LIBRARY.F, 'retired A/B/C/F gone')

// 2. scaleMeal: half and double
const half = scaleMeal(CHKN, 0.5)
eq(half.kcal, 268, 'kcal scales to half (535*0.5=267.5→268)')
eq(half.protein, 26, 'protein scales to half (51*0.5=25.5→26)')
eq(half.ingredients[0].qty, 70, 'chicken 140g → 70g at 0.5')
const dbl = scaleMeal(CHKN, 2)
eq(dbl.kcal, 1070, 'kcal doubles')
eq(dbl.ingredients[0].qty, 280, 'chicken 140g → 280g at 2x')
eq(scaleMeal(CHKN, 1).kcal, 535, 'x1 is identity')

// 3. whole-count + null ("to taste") ingredients
const oats = MEAL_LIBRARY.berry_chia_oats // eggs: 2 whole
const eggIng = scaleMeal(oats, 1.5).ingredients.find((i) => i.name === 'Whole eggs')
eq(eggIng.qty, 3, 'eggs 2 → 3 at 1.5x (whole count, one decimal)')
const wrap = MEAL_LIBRARY.E
const lettuce = scaleMeal(wrap, 2).ingredients.find((i) => i.name === 'Lettuce')
eq(lettuce.qty, null, 'to-taste ingredient stays null under scaling')

// 4. per-ingredient override wins over scaling
const ov = scaleMeal(CHKN, 1, { 0: 200 })
eq(ov.ingredients[0].qty, 200, 'override sets chicken to 200g regardless of servings')
eq(ov.ingredients[1].qty, CHKN.ingredients[1].qty, 'non-overridden ingredient unchanged at x1')

// 5. SERVING_OPTIONS are the fractional set
eq(JSON.stringify(SERVING_OPTIONS), JSON.stringify([0.5, 1, 1.5, 2]), 'serving options 0.5–2')

// 6. ingredientLine formatting
eq(ingredientLine({ name: 'Cooked chicken breast', qty: 140, unit: 'g', note: '' }), '140 g Cooked chicken breast', 'gram line')
eq(ingredientLine({ name: 'Whole eggs', qty: 2, unit: '', note: '' }), '2× Whole eggs', 'whole-count line')
eq(ingredientLine({ name: 'Lettuce', qty: null, unit: '', note: 'to taste' }), 'Lettuce (to taste)', 'to-taste line')

// 7. mealEntry = ONE scaled entry (no ingredient double-count), counts as consumed
const e1 = mealEntry(CHKN, 'lunch', 1000, 1)
eq(e1.kcal, 535, 'entry kcal = recipe kcal at x1')
eq(e1.protein, 51, 'entry protein at x1')
eq(e1.recipeId, 'chicken_broccoli_rice', 'entry carries recipeId')
eq(e1.servings, 1, 'entry carries servings')
eq(e1.fromPlan, true, 'entry flagged fromPlan for logged-detection')
ok(typeof e1.ingredients === 'undefined', 'entry has NO ingredient array (single aggregate, no double-count)')
const e2 = mealEntry(CHKN, 'lunch', 1000, 2)
eq(e2.kcal, 1070, 'entry scales with servings')
ok(e2.name.includes('2×'), 'scaled entry name notes the multiple')
eq(mealEntry(MEAL_LIBRARY.G, 'lunch', 1).provisional, true, 'estimate recipe logs provisional')

// 8. idempotent seeding + custom override + hide
const prof0 = {}
eq(allMeals(prof0).length, MEAL_LIST.length, 'no custom → library length')
eq(allMeals(prof0).length, MEAL_LIST.length, 'seeding is idempotent (stable length)')
const profHidden = { hiddenMeals: ['G'] }
ok(!allMealsMap(profHidden).G, 'hidden seeded recipe removed from map')
const custom = { id: 'c_test', name: 'My Bowl', category: 'lunch', kcal: 400, protein: 40, carbs: 30, fat: 10, fiber: 5, sugar: 3, ingredients: [], steps: [], custom: true }
const profCustom = { customMeals: { c_test: custom, chicken_broccoli_rice: { ...CHKN, kcal: 999 } } }
eq(mealById('c_test', profCustom).name, 'My Bowl', 'custom recipe resolves by id')
eq(mealById('chicken_broccoli_rice', profCustom).kcal, 999, 'custom override wins over seeded')
eq(allMeals(profCustom).length, MEAL_LIST.length + 1, 'custom adds exactly one new entry')

// 9. favorites toggle (pure)
eq(isFavorite({}, 'G'), false, 'nothing favorited initially')
const fav1 = toggleFavorite({}, 'G')
eq(isFavorite({ favoriteMeals: fav1 }, 'G'), true, 'toggle adds favorite')
const fav2 = toggleFavorite({ favoriteMeals: fav1 }, 'G')
eq(isFavorite({ favoriteMeals: fav2 }, 'G'), false, 'toggle again removes it')

// 10. removeMealPatch: custom dropped, seeded hidden (recoverable)
const rmCustom = removeMealPatch(profCustom, 'c_test')
ok(!rmCustom.customMeals.c_test, 'removing a custom recipe drops it')
ok(!rmCustom.hiddenMeals.includes('c_test'), 'custom removal does not add to hidden')
const rmSeed = removeMealPatch({}, 'G')
ok(rmSeed.hiddenMeals.includes('G'), 'removing a seeded recipe hides it (recoverable)')

// 11. normalizeRecipe coerces strings → numbers, drops blank ingredients
const norm = normalizeRecipe({ name: '  Tuna Bowl ', category: 'lunch', kcal: '450', protein: '44', ingredients: [{ name: 'Tuna', qty: '120', unit: 'g' }, { name: '', qty: '' }], steps: ['Mix', ''] }, 'c_tuna')
eq(norm.kcal, 450, 'kcal string coerced to number')
eq(norm.name, 'Tuna Bowl', 'name trimmed')
eq(norm.ingredients.length, 1, 'blank ingredient dropped')
eq(norm.ingredients[0].qty, 120, 'ingredient qty coerced')
eq(norm.steps.length, 1, 'blank step dropped')

// 12. makeCustomId is unique
const id1 = makeCustomId('Tuna Bowl', {})
const id2 = makeCustomId('Tuna Bowl', { customMeals: { [id1]: norm } })
ok(id1 !== id2, 'second same-named custom id is distinct')

// 13. editing a recipe does NOT mutate an already-logged entry (immutability)
const loggedBefore = mealEntry(CHKN, 'lunch', 1000, 1)
scaleMeal(CHKN, 2) // operate on it
eq(loggedBefore.kcal, 535, 'previously built entry is unaffected by later scaling')

// 14. plan + grocery wiring uses the new ids
const monday = mealPlanForDate({}, '2026-12-28') // a Monday
ok(monday.some((r) => r.meal.id === 'chicken_broccoli_rice'), 'Monday plan references a new recipe')
const pdt = planDayTotals({}, '2026-12-28', { protein: 170, kcal: 1950 })
ok(pdt.totals.kcal > 1500, 'planned day totals sum the rotation')
const groc = weeklyGroceryPlan({}, '2026-12-28', 7)
ok(groc.some((g) => g.groceryId === 'chicken_breast'), 'weekly grocery plan includes chicken')
ok(groc.some((g) => g.groceryId === 'black_beans'), 'weekly grocery plan includes a newly-mapped item')
ok(Object.keys(MEAL_GROCERIES).every((k) => MEAL_LIBRARY[k]), 'every grocery-mapped id is a real seeded recipe')

// 15. recentRecipeIds reads consumed logs, most-recent-first, deduped
const st = { days: {
  '2026-12-27': { food: [{ recipeId: 'chicken_broccoli_rice' }, { recipeId: 'greek_yogurt_crunch' }] },
  '2026-12-25': { food: [{ recipeId: 'chicken_broccoli_rice' }, { kcal: 100 }] },
} }
const recents = recentRecipeIds(st, '2026-12-27', 14)
eq(recents[0], 'greek_yogurt_crunch', 'most recent consumed recipe first')
eq(recents.filter((x) => x === 'chicken_broccoli_rice').length, 1, 'recents deduped')

console.log(`\nmeals.test: ${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
