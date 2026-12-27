import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  allMeals, allMealsMap, CATEGORY_ORDER, SLOT_LABEL, SLOTS, SERVING_OPTIONS,
  scaleMeal, ingredientLine, isFavorite, recentRecipeIds,
} from './meals'

/* ---------- Recipe library: browse → view → log, plus custom CRUD -----------
 * A light full-screen surface (matches the app's modals). Browse by category,
 * search, favorite, and see what you've eaten recently. "View" opens a recipe
 * with a serving selector that scales calories, every macro AND the ingredient
 * amounts; "Log" drops ONE scaled diary entry (the aggregate recipe, never its
 * ingredients separately). New / Edit / Duplicate / Delete manage custom
 * recipes; editing a seeded recipe stores a custom override, deleting one hides
 * it (recoverable). Planned meals live in the weekly plan, not here — nothing
 * on this screen counts toward the day until you actually log it.
 *   state · profile · today · onLog(meal,slot,servings) · onToggleFav(id)
 *   onSaveRecipe(input, editId) · onDeleteRecipe(id) · onClose()
 * -------------------------------------------------------------------------- */
export default function MealLibrary({ state, profile, today, onLog, onToggleFav, onSaveRecipe, onDeleteRecipe, onClose }) {
  const [tab, setTab] = useState('all')      // all | <category> | favorites
  const [q, setQ] = useState('')
  const [selId, setSelId] = useState(null)   // recipe id in detail view
  const [editing, setEditing] = useState(null) // 'new' | recipe-id | null

  const meals = useMemo(() => allMeals(profile), [profile])
  const byId = useMemo(() => allMealsMap(profile), [profile])
  const recents = useMemo(() => recentRecipeIds(state, today, 14).map((id) => byId[id]).filter(Boolean).slice(0, 6), [state, today, byId])

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return meals.filter((m) => {
      if (tab === 'favorites') { if (!isFavorite(profile, m.id)) return false }
      else if (tab !== 'all' && m.category !== tab) return false
      if (!needle) return true
      return m.name.toLowerCase().includes(needle) ||
        (m.ingredients || []).some((it) => it.name.toLowerCase().includes(needle))
    }).sort((a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) || a.name.localeCompare(b.name))
  }, [meals, tab, q, profile])

  const sel = selId ? byId[selId] : null

  const body = editing != null
    ? <RecipeEditor initial={editing === 'new' ? null : byId[editing]} editId={editing === 'new' ? null : editing}
        onSave={(input, id) => { const newId = onSaveRecipe(input, id); setEditing(null); if (newId) setSelId(newId) }}
        onCancel={() => setEditing(null)} />
    : sel
      ? <RecipeDetail meal={sel} profile={profile} onBack={() => setSelId(null)}
          fav={isFavorite(profile, sel.id)} onToggleFav={() => onToggleFav(sel.id)}
          onLog={(slot, servings) => { onLog(sel, slot, servings); onClose() }}
          onEdit={() => setEditing(sel.id)} onDuplicate={() => setEditing('new') /* editor seeds from blank; duplicate handled below */}
          onDuplicateFrom={() => { const nid = onSaveRecipe({ ...sel, name: `${sel.name} (copy)`, createdAt: Date.now() }, null); if (nid) setSelId(nid) }}
          onDelete={() => { onDeleteRecipe(sel.id); setSelId(null) }} />
      : <Browse tab={tab} setTab={setTab} q={q} setQ={setQ} filtered={filtered} recents={recents}
          profile={profile} onToggleFav={onToggleFav}
          onOpen={(id) => setSelId(id)} onQuickLog={(m, s) => { onLog(m, m.category, s); onClose() }}
          onNew={() => setEditing('new')} />

  return createPortal(
    <div className="fixed inset-0 z-[70] flex h-[100dvh] flex-col overscroll-none bg-[#f1ede4] fade-in">
      <div className="mx-auto flex w-full min-h-0 max-w-xl flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between px-5 pb-1 pt-5">
          <h2 className="font-display text-[22px] font-semibold text-[#23211c]">Recipes</h2>
          <button onClick={onClose} aria-label="Close" className="-mr-1 text-[26px] leading-none text-[#a39c8d] active:scale-90">×</button>
        </div>
        {body}
      </div>
    </div>,
    document.body
  )
}

// ---- browse list ----------------------------------------------------------
function Browse({ tab, setTab, q, setQ, filtered, recents, profile, onToggleFav, onOpen, onQuickLog, onNew }) {
  const tabs = [['all', 'All'], ['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['dinner', 'Dinner'], ['snack', 'Snack'], ['favorites', 'Favorites']]
  return (
    <>
      <div className="shrink-0 px-5">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search recipes or ingredients"
          className="w-full rounded-full border border-[#e0d9c9] bg-[#fbf9f3] px-4 py-2.5 text-[14px] text-[#23211c] outline-none placeholder:text-[#b0a994] focus:border-[#3d4a32]" />
        <div className="mt-2.5 -mx-5 flex gap-1.5 overflow-x-auto px-5 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {tabs.map(([k, label]) => (
            <button key={k} onClick={() => setTab(k)}
              className={`shrink-0 rounded-full px-3 py-1.5 text-[12.5px] font-medium transition active:scale-95 ${tab === k ? 'bg-[#3d4a32] text-[#f4f1e8]' : 'border border-[#ddd5c5] text-[#5c5542]'}`}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6 pt-3">
        {tab === 'all' && !q && recents.length > 0 && (
          <div className="mb-4">
            <p className="mb-1.5 text-[11px] font-medium uppercase tracking-[0.14em] text-[#9a9482]">Recently eaten</p>
            <div className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {recents.map((m) => (
                <button key={m.id} onClick={() => onOpen(m.id)}
                  className="shrink-0 rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] px-3 py-2 text-left active:scale-[0.98]">
                  <span className="block max-w-[150px] truncate text-[13px] font-medium text-[#23211c]">{m.name}</span>
                  <span className="block text-[11px] text-[#8a8474]">{m.kcal} cal · {m.protein}g P</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-col gap-2.5">
          {filtered.map((m) => (
            <RecipeCard key={m.id} meal={m} fav={isFavorite(profile, m.id)} onToggleFav={() => onToggleFav(m.id)}
              onOpen={() => onOpen(m.id)} onQuickLog={(s) => onQuickLog(m, s)} />
          ))}
          {!filtered.length && <p className="py-10 text-center text-[13px] text-[#9a9482]">No recipes here yet.</p>}
        </div>

        <button onClick={onNew} className="mt-4 w-full rounded-2xl border border-dashed border-[#cdc5b2] py-3 text-[13px] font-medium text-[#5c5542] active:scale-[0.99]">
          + New recipe
        </button>
      </div>
    </>
  )
}

function RecipeCard({ meal, fav, onToggleFav, onOpen, onQuickLog }) {
  const [serv, setServ] = useState(1)
  const m = scaleMeal(meal, serv)
  return (
    <div className="rounded-2xl border border-[#e6dfd0] bg-[#fbf9f3] p-3.5">
      <div className="flex items-start justify-between gap-2">
        <button onClick={onOpen} className="min-w-0 flex-1 text-left">
          <span className="block text-[15px] font-semibold leading-tight text-[#23211c]">{meal.name}{meal.customizable ? <span className="text-[11px] font-normal text-[#a3894a]"> · customize</span> : null}</span>
          <span className="mt-0.5 block text-[12px] text-[#8a8474]">{m.kcal} cal · {m.protein}g P · {m.carbs}g C · {m.fat}g F{meal.timeMin ? ` · ${meal.timeMin} min` : ''}{meal.estimate ? ' · est' : ''}</span>
        </button>
        <button onClick={onToggleFav} aria-label={fav ? 'Unfavorite' : 'Favorite'}
          className={`shrink-0 rounded-full px-2 py-1 text-[16px] leading-none ${fav ? 'text-[#3d4a32]' : 'text-[#c4bca8]'}`}>{fav ? '★' : '☆'}</button>
      </div>
      <div className="mt-2.5 flex items-center gap-2">
        <ServingPicker value={serv} onChange={setServ} compact />
        <button onClick={onOpen} className="ml-auto rounded-full border border-[#d8d1c2] bg-white px-3 py-1.5 text-[12px] font-medium text-[#4a463c] active:scale-95">View</button>
        <button onClick={() => onQuickLog(serv)} className="rounded-full bg-[#3d4a32] px-3.5 py-1.5 text-[12px] font-semibold text-[#f4f1e8] active:scale-95">Log</button>
      </div>
    </div>
  )
}

// ---- detail ---------------------------------------------------------------
function RecipeDetail({ meal, onBack, fav, onToggleFav, onLog, onEdit, onDuplicateFrom, onDelete }) {
  const [serv, setServ] = useState(meal.servings || 1)
  const [slot, setSlot] = useState(meal.category && SLOTS.includes(meal.category) ? meal.category : 'lunch')
  const [variant, setVariant] = useState(null) // variant id or null (base)
  const [confirmDel, setConfirmDel] = useState(false)
  const base = variant ? { ...meal, ...meal.variants.find((v) => v.id === variant) } : meal
  const m = scaleMeal(base, serv)
  const isCustom = !!meal.custom

  return (
    <>
      <div className="flex shrink-0 items-center justify-between px-5 pb-1">
        <button onClick={onBack} className="-ml-1 rounded-full px-2 py-1 text-[13px] font-medium text-[#8a8474] active:opacity-70">‹ Back</button>
        <button onClick={onToggleFav} aria-label={fav ? 'Unfavorite' : 'Favorite'}
          className={`rounded-full px-2 py-1 text-[18px] leading-none ${fav ? 'text-[#3d4a32]' : 'text-[#c4bca8]'}`}>{fav ? '★' : '☆'}</button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <h3 className="font-display text-[24px] font-semibold leading-tight text-[#23211c]">{meal.name}</h3>
        <p className="mt-1 text-[12px] uppercase tracking-[0.14em] text-[#9a9482]">
          {SLOT_LABEL[meal.category] || meal.category}{meal.timeMin ? ` · ${meal.timeMin} min ${meal.timeKind === 'prep' ? 'prep' : 'cook'}` : ''}{isCustom ? ' · custom' : ''}
        </p>
        {meal.note && <p className="mt-2 rounded-xl bg-[#f7ecd6] px-3 py-2 text-[12.5px] leading-snug text-[#8a5a1e]">{meal.note}</p>}

        {/* serving selector */}
        <div className="mt-4 flex items-center gap-2">
          <span className="text-[12px] font-medium text-[#5c5542]">Servings</span>
          <ServingPicker value={serv} onChange={setServ} />
        </div>

        {meal.variants?.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            <button onClick={() => setVariant(null)} className={`rounded-full px-2.5 py-1 text-[11.5px] font-medium ${!variant ? 'bg-[#3d4a32] text-[#f4f1e8]' : 'border border-[#ddd5c5] text-[#5c5542]'}`}>Standard</button>
            {meal.variants.map((v) => (
              <button key={v.id} onClick={() => setVariant(v.id)} className={`rounded-full px-2.5 py-1 text-[11.5px] font-medium ${variant === v.id ? 'bg-[#3d4a32] text-[#f4f1e8]' : 'border border-[#ddd5c5] text-[#5c5542]'}`}>{v.name}</button>
            ))}
          </div>
        )}

        {/* nutrition */}
        <div className="mt-4 grid grid-cols-3 gap-2">
          {[['Calories', m.kcal], ['Protein', `${m.protein}g`], ['Carbs', `${m.carbs}g`], ['Fat', `${m.fat}g`], ['Fiber', `${m.fiber}g`], ['Sugar', `${m.sugar}g`]].map(([k, v]) => (
            <div key={k} className="rounded-xl border border-[#e6dfd0] bg-[#fbf9f3] px-2.5 py-2 text-center">
              <div className="font-display text-[17px] font-semibold tabular-nums text-[#23211c]">{v}</div>
              <div className="text-[10.5px] uppercase tracking-wide text-[#9a9482]">{k}</div>
            </div>
          ))}
        </div>

        {/* ingredients (scaled) */}
        {base.ingredients?.length > 0 && (
          <div className="mt-5">
            <p className="text-[12px] font-medium uppercase tracking-[0.14em] text-[#9a9482]">Ingredients{serv !== 1 ? ` · ${serv}×` : ''}</p>
            <ul className="mt-1.5 flex flex-col gap-1">
              {m.ingredients.map((it, i) => (
                <li key={i} className="flex items-baseline justify-between gap-3 text-[14px] text-[#3a362c]">
                  <span>{it.name}{it.note ? <span className="text-[#9a9482]"> · {it.note}</span> : null}</span>
                  <span className="shrink-0 tabular-nums text-[#6f6a5d]">{it.qty == null ? '—' : it.unit === '' ? `${it.qty}×` : `${it.qty} ${it.unit}`}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* instructions */}
        {meal.steps?.length > 0 && (
          <div className="mt-5">
            <p className="text-[12px] font-medium uppercase tracking-[0.14em] text-[#9a9482]">Method</p>
            <ol className="mt-1.5 flex flex-col gap-2">
              {meal.steps.map((s, i) => (
                <li key={i} className="flex gap-2.5 text-[14px] leading-snug text-[#3a362c]">
                  <span className="shrink-0 font-display text-[14px] font-semibold text-[#9aa581]">{i + 1}</span><span>{s}</span>
                </li>
              ))}
            </ol>
          </div>
        )}

        {/* manage */}
        <div className="mt-6 flex flex-wrap gap-2 border-t border-[#e6dfd0] pt-4">
          <button onClick={onEdit} className="rounded-full border border-[#d8d1c2] bg-white px-3 py-1.5 text-[12px] font-medium text-[#4a463c] active:scale-95">Edit</button>
          <button onClick={onDuplicateFrom} className="rounded-full border border-[#d8d1c2] bg-white px-3 py-1.5 text-[12px] font-medium text-[#4a463c] active:scale-95">Duplicate</button>
          {!confirmDel
            ? <button onClick={() => setConfirmDel(true)} className="rounded-full border border-[#e0ccc0] bg-white px-3 py-1.5 text-[12px] font-medium text-[#9a5a44] active:scale-95">{isCustom ? 'Delete' : 'Hide'}</button>
            : <button onClick={onDelete} className="rounded-full bg-[#9a5a44] px-3 py-1.5 text-[12px] font-semibold text-[#f4f1e8] active:scale-95">{isCustom ? 'Delete — tap to confirm' : 'Hide — tap to confirm'}</button>}
        </div>
      </div>

      {/* log footer */}
      <div className="shrink-0 border-t border-[#e6dfd0] bg-[#f1ede4] px-5 py-3">
        <div className="mb-2 flex gap-1.5">
          {SLOTS.map((s) => (
            <button key={s} onClick={() => setSlot(s)} className={`flex-1 rounded-full py-1.5 text-[11.5px] font-medium transition active:scale-95 ${slot === s ? 'bg-[#2a3122] text-[#f4f1e8]' : 'border border-[#ddd5c5] text-[#5c5542]'}`}>{SLOT_LABEL[s]}</button>
          ))}
        </div>
        <button onClick={() => onLog(slot, serv)} className="w-full rounded-full bg-[#3d4a32] py-3 text-[15px] font-semibold text-[#f4f1e8] active:scale-95">
          Log {serv !== 1 ? `${serv}× ` : ''}to {SLOT_LABEL[slot].toLowerCase()} · {m.kcal} cal
        </button>
      </div>
    </>
  )
}

function ServingPicker({ value, onChange, compact }) {
  return (
    <div className={`inline-flex overflow-hidden rounded-full border border-[#ddd5c5] ${compact ? '' : ''}`}>
      {SERVING_OPTIONS.map((s) => (
        <button key={s} onClick={() => onChange(s)}
          className={`px-2.5 ${compact ? 'py-1 text-[11px]' : 'py-1.5 text-[12px]'} font-semibold tabular-nums transition ${value === s ? 'bg-[#3d4a32] text-[#f4f1e8]' : 'bg-white text-[#5c5542]'}`}>
          {s}×
        </button>
      ))}
    </div>
  )
}

// ---- editor (create / edit custom recipe) ---------------------------------
function RecipeEditor({ initial, editId, onSave, onCancel }) {
  const [f, setF] = useState(() => ({
    name: initial?.name || '', category: initial?.category || 'lunch',
    timeMin: initial?.timeMin ?? '', timeKind: initial?.timeKind || 'cook',
    kcal: initial?.kcal ?? '', protein: initial?.protein ?? '', carbs: initial?.carbs ?? '',
    fat: initial?.fat ?? '', fiber: initial?.fiber ?? '', sugar: initial?.sugar ?? '',
    ingredients: initial?.ingredients?.length ? initial.ingredients.map((it) => ({ ...it, qty: it.qty ?? '' })) : [{ name: '', qty: '', unit: 'g', note: '' }],
    steps: initial?.steps?.length ? [...initial.steps] : [''],
  }))
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }))
  const setIng = (i, k, v) => setF((p) => ({ ...p, ingredients: p.ingredients.map((it, n) => n === i ? { ...it, [k]: v } : it) }))
  const addIng = () => setF((p) => ({ ...p, ingredients: [...p.ingredients, { name: '', qty: '', unit: 'g', note: '' }] }))
  const rmIng = (i) => setF((p) => ({ ...p, ingredients: p.ingredients.filter((_, n) => n !== i) }))
  const setStep = (i, v) => setF((p) => ({ ...p, steps: p.steps.map((s, n) => n === i ? v : s) }))
  const addStep = () => setF((p) => ({ ...p, steps: [...p.steps, ''] }))
  const rmStep = (i) => setF((p) => ({ ...p, steps: p.steps.filter((_, n) => n !== i) }))
  const canSave = f.name.trim() && Number(f.kcal) > 0

  const num = (k, label) => (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] font-medium text-[#8a8474]">{label}</span>
      <input inputMode="numeric" value={f[k]} onChange={(e) => set(k, e.target.value.replace(/[^0-9.]/g, ''))}
        className="w-full rounded-lg border border-[#ddd5c5] bg-white px-2.5 py-1.5 text-[14px] tabular-nums text-[#23211c] outline-none focus:border-[#3d4a32]" />
    </label>
  )

  return (
    <>
      <div className="flex shrink-0 items-center justify-between px-5 pb-1">
        <button onClick={onCancel} className="-ml-1 rounded-full px-2 py-1 text-[13px] font-medium text-[#8a8474]">Cancel</button>
        <span className="text-[13px] font-medium text-[#5c5542]">{editId ? 'Edit recipe' : 'New recipe'}</span>
        <button onClick={() => canSave && onSave(f, editId)} disabled={!canSave}
          className="rounded-full bg-[#3d4a32] px-3.5 py-1.5 text-[12px] font-semibold text-[#f4f1e8] active:scale-95 disabled:opacity-40">Save</button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-8 pt-1">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-[#8a8474]">Name</span>
          <input value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Tuna Rice Bowl"
            className="w-full rounded-lg border border-[#ddd5c5] bg-white px-3 py-2 text-[15px] text-[#23211c] outline-none focus:border-[#3d4a32]" />
        </label>

        <div className="mt-3 grid grid-cols-2 gap-2.5">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-[#8a8474]">Category</span>
            <select value={f.category} onChange={(e) => set('category', e.target.value)}
              className="w-full rounded-lg border border-[#ddd5c5] bg-white px-2.5 py-2 text-[14px] text-[#23211c] outline-none focus:border-[#3d4a32]">
              {CATEGORY_ORDER.map((c) => <option key={c} value={c}>{SLOT_LABEL[c]}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-[#8a8474]">Time (min)</span>
            <input inputMode="numeric" value={f.timeMin} onChange={(e) => set('timeMin', e.target.value.replace(/[^0-9]/g, ''))}
              className="w-full rounded-lg border border-[#ddd5c5] bg-white px-2.5 py-2 text-[14px] tabular-nums text-[#23211c] outline-none focus:border-[#3d4a32]" />
          </label>
        </div>

        <p className="mt-4 text-[11px] font-medium uppercase tracking-[0.14em] text-[#9a9482]">Per serving</p>
        <div className="mt-1.5 grid grid-cols-3 gap-2">
          {num('kcal', 'Calories')}{num('protein', 'Protein')}{num('carbs', 'Carbs')}
          {num('fat', 'Fat')}{num('fiber', 'Fiber')}{num('sugar', 'Sugar')}
        </div>

        <div className="mt-5 flex items-center justify-between">
          <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-[#9a9482]">Ingredients</p>
          <button onClick={addIng} className="text-[12px] font-medium text-[#3d4a32]">+ Add</button>
        </div>
        <div className="mt-1.5 flex flex-col gap-1.5">
          {f.ingredients.map((it, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <input value={it.name} onChange={(e) => setIng(i, 'name', e.target.value)} placeholder="Ingredient"
                className="min-w-0 flex-1 rounded-lg border border-[#ddd5c5] bg-white px-2.5 py-1.5 text-[13px] text-[#23211c] outline-none focus:border-[#3d4a32]" />
              <input inputMode="numeric" value={it.qty} onChange={(e) => setIng(i, 'qty', e.target.value.replace(/[^0-9.]/g, ''))} placeholder="qty"
                className="w-14 rounded-lg border border-[#ddd5c5] bg-white px-2 py-1.5 text-[13px] tabular-nums text-[#23211c] outline-none focus:border-[#3d4a32]" />
              <select value={it.unit} onChange={(e) => setIng(i, 'unit', e.target.value)}
                className="w-16 rounded-lg border border-[#ddd5c5] bg-white px-1.5 py-1.5 text-[12px] text-[#23211c] outline-none focus:border-[#3d4a32]">
                <option value="g">g</option><option value="ml">ml</option><option value="">ea</option>
              </select>
              <button onClick={() => rmIng(i)} aria-label="Remove" className="shrink-0 px-1 text-[18px] leading-none text-[#c4bca8]">×</button>
            </div>
          ))}
        </div>

        <div className="mt-5 flex items-center justify-between">
          <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-[#9a9482]">Method</p>
          <button onClick={addStep} className="text-[12px] font-medium text-[#3d4a32]">+ Add</button>
        </div>
        <div className="mt-1.5 flex flex-col gap-1.5">
          {f.steps.map((s, i) => (
            <div key={i} className="flex items-start gap-1.5">
              <span className="pt-2 font-display text-[13px] font-semibold text-[#9aa581]">{i + 1}</span>
              <textarea value={s} onChange={(e) => setStep(i, e.target.value)} rows={2} placeholder="Step"
                className="min-w-0 flex-1 resize-none rounded-lg border border-[#ddd5c5] bg-white px-2.5 py-1.5 text-[13px] leading-snug text-[#23211c] outline-none focus:border-[#3d4a32]" />
              <button onClick={() => rmStep(i)} aria-label="Remove" className="pt-1.5 text-[18px] leading-none text-[#c4bca8]">×</button>
            </div>
          ))}
        </div>

        {!canSave && <p className="mt-4 text-[11px] text-[#a39c8d]">Give it a name and calories to save.</p>}
      </div>
    </>
  )
}
