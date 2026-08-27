// Share a weekly plan.
//
// Two jobs:
//  1. A small, self-contained file a friend can import into THEIR openGym — just the
//     routines + the week schedule + the custom exercises those routines use. It never
//     carries workouts, weigh-ins or settings, and importing MERGES (adds routines with
//     fresh ids) so nothing the friend already has is touched.
//  2. A clean, printable page (Save as PDF) where a single exercise never splits across
//     a page break — each exercise, and each routine that fits, stays in one place.

import { BODYPARTS, EXIDX, isBodyweightEq } from './exercises.js'
import { modeOf, fmtSec, isBw, isPerSide, sideReps, MAX_PLANNED_WARMUPS } from './history.js'
import { uid, todayISO, DAYN, fmtNum, exCount } from './format.js'
import { t, exerciseNameFor } from './i18n-core.js'

const PLAN_FMT = 1
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]   // Mon-first, matching the Plan screen
const UNITS = new Set(['kg', 'lb'])
const PROGRESSIONS = new Set(['off', 'linear', 'greyskull', 'double', 'time'])
const ROOT_KEYS = new Set(['opengym_plan', 'exported', 'name', 'unit', 'weightUnit', 'week', 'routines', 'customEx'])
const ROUTINE_KEYS = new Set(['id', 'name', 'emoji', 'prog', 'ex'])
const EX_KEYS = new Set(['id', 'sets', 'mode', 'reps', 'weight', 'bodyweight', 'side', 'inc', 'repsMin', 'repsMax', 'sec', 'min', 'speed', 'prog', 'sg', 'note', 'warmupSets', 'intensifier'])
const CUSTOM_KEYS = new Set(['id', 'n', 'bp', 'desc'])
const BODY_PARTS = new Set(BODYPARTS)

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const catalogueExercise = id => own(EXIDX, id) ? EXIDX[id] : null
const object = v => !!v && typeof v === 'object' && !Array.isArray(v)
const finite = v => typeof v === 'number' && Number.isFinite(v)
const integer = v => finite(v) && Number.isInteger(v)
const trimmed = v => typeof v === 'string' ? v.trim() : null
const fail = message => { throw new Error(t(message)) }
const assertKeys = (value, allowed, kind) => {
  if (!object(value)) fail(`invalid ${kind}`)
  const unknown = Object.keys(value).find(k => !allowed.has(k))
  if (unknown) fail(`${kind} contains unsupported field “${unknown}”`)
}
const assertString = (value, kind) => {
  if (typeof value !== 'string' || !value.trim()) fail(`invalid ${kind}`)
  return value.trim()
}
const assertProgression = (value, kind) => {
  if (value != null && !PROGRESSIONS.has(value)) fail(`invalid ${kind} progression`)
}

function canonicalUnit(value) {
  if (value === 'lbs') return 'lb'
  return UNITS.has(value) ? value : null
}

function isoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function convertLoad(value, sourceUnit, destinationUnit) {
  if (!value || !sourceUnit || sourceUnit === destinationUnit) return value
  const kg = sourceUnit === 'lb' ? value * 0.45359237 : value
  const converted = destinationUnit === 'lb' ? kg / 0.45359237 : kg
  return Math.round(converted * 10) / 10
}

// Keep only the meaningful config fields, so the file stays small and readable.
function cleanEx(e, customById) {
  const custom = customById.get(e.id)
  const mode = ['reps', 'time', 'cardio'].includes(e.mode)
    ? e.mode
    : (custom?.bp === 'cardio' ? 'cardio' : modeOf(e))
  const o = { id: e.id, sets: e.sets, mode }
  if (mode === 'cardio') {
    if (e.min != null) o.min = e.min
    if (e.speed != null) o.speed = e.speed
  } else if (mode === 'time') {
    if (e.sec != null) o.sec = e.sec
    if (e.weight) o.weight = e.weight
  } else {
    if (e.reps != null) o.reps = e.reps
    if (e.weight) o.weight = e.weight
  }
  if (mode === 'reps' && e.bodyweight != null && e.bodyweight !== isBodyweightEq(e.id)) o.bodyweight = e.bodyweight
  if (e.side && mode === 'reps') o.side = true
  if (e.prog) o.prog = e.prog
  if (mode !== 'cardio' && e.inc > 0) o.inc = e.inc
  if (mode === 'reps' && e.repsMin != null) o.repsMin = e.repsMin
  if (mode === 'reps' && e.repsMax != null) o.repsMax = e.repsMax
  if (e.sg) o.sg = e.sg
  if (e.note) o.note = e.note.trim().slice(0, 500)
  const warm = mode === 'cardio' ? 0 : cleanWarmupSets(e.warmupSets)
  if (warm) o.warmupSets = warm
  const intens = mode === 'reps' ? cleanIntensifier(e.intensifier) : null
  if (intens) o.intensifier = intens
  return o
}

/** Clamped the same way buildSets clamps it on the way out — the stepper showed a hand-edited
 *  plan file's "999" verbatim, because the clamp only happened when the rows were built. */
function cleanWarmupSets(v) {
  const n = finite(v) ? Math.round(v) : 0
  return n > 0 ? Math.min(MAX_PLANNED_WARMUPS, n) : 0
}

/** Keep the floors the config sheet and applyIntensifierPlan already enforce, and nothing else:
 *  a plan file is someone else's data, so anything unrecognised is dropped rather than trusted. */
function cleanIntensifier(x) {
  const type = x && x.type
  if (type === 'dropset') {
    return { type, count: Math.max(1, Math.round(x.count) || 1), pct: Math.max(5, Math.round(x.pct) || 20) }
  }
  if (type === 'restpause') {
    return { type, totalReps: Math.max(1, Math.round(x.totalReps) || 1), restSec: Math.max(5, Math.round(x.restSec) || 15) }
  }
  return null
}

/** Build the shareable bundle: every routine, the week schedule, referenced customs. */
export function buildPlanBundle(S, name) {
  const unit = canonicalUnit(S.unit)
  if (!unit) fail('invalid plan unit')
  const customById = new Map((S.customEx || []).map(c => [c.id, c]))
  const routines = (S.routines || []).map(r => ({
    id: r.id,
    name: trimmed(r.name) || '',
    ...(r.emoji ? { emoji: r.emoji } : {}),
    ...(r.prog ? { prog: r.prog } : {}),
    ex: (r.ex || []).map(e => cleanEx(e, customById))
  }))
  const customEx = []
  const seenCustom = new Set()
  routines.forEach(r => r.ex.forEach(e => {
    const c = customById.get(e.id)
    if (!c || seenCustom.has(c.id)) return
    seenCustom.add(c.id)
    const desc = trimmed(c.desc)
    customEx.push({ id: c.id, n: trimmed(c.n) || '', bp: c.bp, ...(desc ? { desc: desc.slice(0, 1000) } : {}) })
  }))
  const week = {}
  WEEK_ORDER.forEach(d => { if (S.week?.[d]) week[d] = S.week[d] })
  return { opengym_plan: PLAN_FMT, exported: todayISO(), name: trimmed(name) || '', unit, week, routines, customEx }
}

/**
 * Validate + normalise an imported file. Throws with a friendly message if it isn't one.
 *
 * Every exercise id has to resolve — either to the built-in library or to a custom
 * exercise carried in the same file. An id that resolves to neither (a hand-edited file,
 * an export from a build with a different exercise dataset) is dropped here: kept, it
 * would sit invisibly in the routine and only surface as a blank screen when the routine
 * is trained.
 */
export function parsePlan(raw, destinationUnit) {
  let data
  try { data = typeof raw === 'string' ? JSON.parse(raw) : raw } catch (e) { fail('this isn’t an openGym plan file') }
  assertKeys(data, ROOT_KEYS, 'plan')
  if (data.opengym_plan !== PLAN_FMT) fail('this isn’t a supported openGym plan file')
  if (!UNITS.has(destinationUnit)) fail('invalid destination unit')
  if (!Array.isArray(data.routines) || !object(data.week) || !Array.isArray(data.customEx)) fail('this isn’t an openGym plan file')
  if (own(data, 'exported') && !isoDate(data.exported)) fail('invalid exported date')
  if (own(data, 'name') && typeof data.name !== 'string') fail('invalid plan name')

  const hasUnit = own(data, 'unit')
  const hasAlias = own(data, 'weightUnit')
  const unit = hasUnit && UNITS.has(data.unit) ? data.unit : null
  const alias = hasAlias ? canonicalUnit(data.weightUnit) : null
  if ((hasUnit && !unit) || (hasAlias && !alias)) fail('invalid plan unit')
  if (unit && alias && unit !== alias) fail('conflicting plan units')
  const sourceUnit = unit || alias

  const customIds = new Set()
  const customNames = new Set()
  const customEx = data.customEx.map(c => {
    assertKeys(c, CUSTOM_KEYS, 'custom exercise')
    const id = assertString(c.id, 'custom exercise id')
    if (customIds.has(id) || catalogueExercise(id)) fail('duplicate or colliding custom exercise id')
    customIds.add(id)
    const n = assertString(c.n, 'custom exercise name')
    const bp = assertString(c.bp, 'custom exercise body part')
    if (!BODY_PARTS.has(bp)) fail('invalid custom exercise body part')
    const identity = `${n.toLowerCase()}\u0000${bp}`
    if (customNames.has(identity)) fail('custom exercise name/body-part conflict')
    customNames.add(identity)
    let desc
    if (own(c, 'desc')) {
      if (typeof c.desc !== 'string') fail('invalid custom exercise description')
      desc = c.desc.trim().slice(0, 1000)
    }
    return { id, n, bp, ...(desc ? { desc } : {}) }
  })
  const customById = new Map(customEx.map(c => [c.id, c]))
  const routineIds = new Set()
  const referencedCustom = new Set()
  let dropped = 0
  const routines = data.routines.map(r => {
    assertKeys(r, ROUTINE_KEYS, 'routine')
    const id = assertString(r.id, 'routine id')
    if (routineIds.has(id)) fail('duplicate routine id')
    routineIds.add(id)
    if (typeof r.name !== 'string' || !Array.isArray(r.ex)) fail('invalid routine')
    if (own(r, 'emoji') && typeof r.emoji !== 'string') fail('invalid routine emoji')
    assertProgression(r.prog, 'routine')
    const ex = []
    r.ex.forEach(input => {
      assertKeys(input, EX_KEYS, 'exercise occurrence')
      const exId = assertString(input.id, 'exercise id')
      if (!integer(input.sets) || input.sets < 1) fail('invalid exercise sets')
      const custom = customById.get(exId)
      const catalogue = catalogueExercise(exId)
      const mode = input.mode == null ? ((custom?.bp === 'cardio' || catalogue?.bp === 'cardio') ? 'cardio' : 'reps') : input.mode
      if (!['reps', 'time', 'cardio'].includes(mode)) fail('invalid exercise mode')
      const common = new Set(['id', 'sets', 'mode', 'prog', 'sg', 'note'])
      const applicable = mode === 'reps'
        ? new Set([...common, 'reps', 'weight', 'bodyweight', 'side', 'inc', 'repsMin', 'repsMax', 'warmupSets', 'intensifier'])
        : mode === 'time'
          ? new Set([...common, 'sec', 'weight', 'inc', 'warmupSets'])
          : new Set([...common, 'min', 'speed'])
      const incompatible = Object.keys(input).find(k => !applicable.has(k))
      if (incompatible) fail(`field “${incompatible}” is not valid for ${mode} exercise`)
      assertProgression(input.prog, 'exercise')
      if (own(input, 'sg') && (typeof input.sg !== 'string' || !input.sg.trim())) fail('invalid superset id')
      let note
      if (own(input, 'note')) {
        if (typeof input.note !== 'string') fail('invalid exercise note')
        note = input.note.trim().slice(0, 500)
      }
      const out = { id: exId, sets: input.sets, mode }
      if (mode === 'reps') {
        if (own(input, 'reps') && (!integer(input.reps) || input.reps < 1)) fail('invalid exercise reps')
        if (own(input, 'weight') && (!finite(input.weight) || input.weight < 0)) fail('invalid exercise weight')
        if (own(input, 'bodyweight') && typeof input.bodyweight !== 'boolean') fail('invalid bodyweight flag')
        if (own(input, 'side') && input.side !== true) fail('invalid per-side flag')
        if (own(input, 'inc') && (!finite(input.inc) || input.inc <= 0)) fail('invalid progression increment')
        for (const key of ['repsMin', 'repsMax']) if (own(input, key) && (!integer(input[key]) || input[key] < 1)) fail(`invalid ${key}`)
        if (own(input, 'reps')) out.reps = input.reps
        if (input.weight > 0) out.weight = convertLoad(input.weight, sourceUnit, destinationUnit)
        if (own(input, 'bodyweight')) out.bodyweight = input.bodyweight
        if (input.side) out.side = true
        if (input.inc > 0) out.inc = convertLoad(input.inc, sourceUnit, destinationUnit)
        if (own(input, 'repsMin')) out.repsMin = input.repsMin
        if (own(input, 'repsMax')) out.repsMax = input.repsMax
      } else if (mode === 'time') {
        if (!integer(input.sec) || input.sec < 1) fail('invalid exercise seconds')
        if (own(input, 'weight') && (!finite(input.weight) || input.weight < 0)) fail('invalid exercise weight')
        if (own(input, 'inc') && (!finite(input.inc) || input.inc <= 0)) fail('invalid progression increment')
        out.sec = input.sec
        if (input.weight > 0) out.weight = convertLoad(input.weight, sourceUnit, destinationUnit)
        if (input.inc > 0) out.inc = input.inc
      } else {
        if (!finite(input.min) || input.min <= 0 || !finite(input.speed) || input.speed < 0) fail('invalid cardio prescription')
        out.min = input.min
        out.speed = input.speed
      }
      if (input.prog) out.prog = input.prog
      if (input.sg) out.sg = input.sg
      if (note) out.note = note
      if (own(input, 'warmupSets') && !finite(input.warmupSets)) fail('invalid warm-up count')
      const warm = cleanWarmupSets(input.warmupSets)
      if (warm) out.warmupSets = warm
      if (own(input, 'intensifier')) {
        if (!object(input.intensifier)) fail('invalid intensifier')
        const type = input.intensifier.type
        if (type === 'dropset' || type === 'restpause') {
          const allowed = type === 'dropset' ? new Set(['type', 'count', 'pct']) : new Set(['type', 'totalReps', 'restSec'])
          assertKeys(input.intensifier, allowed, 'intensifier')
          for (const [key, value] of Object.entries(input.intensifier)) if (key !== 'type' && !finite(value)) fail('invalid intensifier value')
          out.intensifier = cleanIntensifier(input.intensifier)
        }
      }
      if (custom) referencedCustom.add(exId)
      if (!custom && !catalogue) { dropped++; return }
      ex.push(out)
    })
    return {
      id,
      name: r.name.trim(),
      ...(r.emoji ? { emoji: r.emoji } : {}),
      ...(r.prog ? { prog: r.prog } : {}),
      ex
    }
  })
  customEx.forEach(c => { if (!referencedCustom.has(c.id)) fail('unreferenced custom exercise') })
  const week = {}
  for (const [day, routineId] of Object.entries(data.week)) {
    if (!/^[0-6]$/.test(day) || typeof routineId !== 'string' || !routineIds.has(routineId)) fail('invalid weekly schedule')
    week[day] = routineId
  }
  if (!sourceUnit) {
    const weighted = routines.some(r => r.ex.some(e => e.weight > 0 || (e.mode === 'reps' && e.inc > 0)))
    if (weighted) fail('plan has load values but no source unit')
  }
  return {
    opengym_plan: PLAN_FMT,
    ...(own(data, 'exported') ? { exported: data.exported } : {}),
    name: own(data, 'name') ? data.name.trim() : '',
    unit: destinationUnit,
    week,
    routines,
    customEx,
    dropped,
    routineCount: routines.length,
    exerciseCount: routines.reduce((n, r) => n + r.ex.length, 0),
    scheduledDays: WEEK_ORDER.filter(d => week[d]).length,
    sourceUnit,
    destinationUnit
  }
}

/**
 * Merge a parsed bundle into a draft state `s` (call inside store.update).
 *  - customs: reuse one you already have with the same name + body part, else add it fresh
 *  - routines: always added as NEW routines (fresh ids) — never overwrites yours
 *  - schedule: optional; when on, the shared week REPLACES yours (days the shared plan
 *    leaves empty become rest days — a half-overwritten week would silently mix two plans)
 */
export function mergePlan(s, bundle, { schedule, destinationUnit } = {}) {
  if (!UNITS.has(destinationUnit) || bundle.destinationUnit !== destinationUnit || s.unit !== destinationUnit) fail('unit changed since plan preview')
  s.customEx = s.customEx || []
  s.routines = s.routines || []
  s.week = s.week || {}
  const exIdMap = new Map()
  bundle.customEx.forEach(c => {
    const wantedName = c.n.trim().toLowerCase()
    const same = s.customEx.find(x => (x.n || '').trim().toLowerCase() === wantedName && x.bp === c.bp)
    if (same) { exIdMap.set(c.id, same.id); return }
    const nid = uid()
    exIdMap.set(c.id, nid)
    s.customEx.push({ id: nid, n: c.n, bp: c.bp, ...(c.desc ? { desc: c.desc } : {}), custom: true, eq: 'custom' })
  })
  const ridMap = new Map()
  bundle.routines.forEach(r => {
    const nid = uid()
    ridMap.set(r.id, nid)
    s.routines.push({
      id: nid,
      name: r.name || t('Shared routine'),
      emoji: r.emoji,
      ...(r.prog ? { prog: r.prog } : {}),
      ex: (r.ex || []).map(e => ({ ...e, id: exIdMap.get(e.id) || e.id }))
    })
  })
  if (schedule) {
    WEEK_ORDER.forEach(d => { delete s.week[d] })
    Object.entries(bundle.week || {}).forEach(([d, oldId]) => {
      if (ridMap.has(oldId)) s.week[d] = ridMap.get(oldId)
    })
  }
  return {
    routines: bundle.routines.length,
    routineIdMap: Object.fromEntries(ridMap),
    customIdMap: Object.fromEntries(exIdMap)
  }
}

/* ------------------------------- printable PDF ------------------------------- */

const esc = str => String(str == null ? '' : str)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// One exercise's scheme, e.g. "3 × 10 · 60 kg", "3 × 0:45" or "2 × 20 min @ 8 km/h".
function scheme(e, unit) {
  const sets = e.sets || 1
  const mode = modeOf(e)
  if (mode === 'cardio') {
    const body = `${e.min || 20} min @ ${fmtNum(e.speed || 8)} km/h`
    return sets > 1 ? `${sets} × ${body}` : body
  }
  let s = mode === 'time' ? `${sets} × ${fmtSec(e.sec || 45)}` : `${sets} × ${e.reps ?? 10}`
  if (e.weight) s += ` · ${isBw(e) ? '+' : ''}${fmtNum(e.weight)} ${unit}`
  // A printed plan is read at the rack, so the split earns its four characters.
  if (mode !== 'time' && isPerSide(e)) s += ` · ${t('{0}/side', fmtNum(sideReps(e.reps ?? 10)))}`
  return s
}

// Group consecutive exercises sharing a superset id into rendered units.
function units(ex) {
  const out = []
  ex.forEach((e, i) => {
    const prev = ex[i - 1]
    if (i > 0 && e.sg && prev?.sg === e.sg) out[out.length - 1].push(e)
    else out.push([e])
  })
  return out
}

function routineHTML(r, unit) {
  const rows = units(r.ex).map(u => {
    const items = u.map(e => {
      const ex = EXIDX[e.id]
      const name = ex ? exerciseNameFor(ex) : t('Unknown exercise')
      const part = ex && ex.bp && ex.bp !== 'cardio' ? `<span class="part">${esc(ex.bp)}</span>` : ''
      const note = e.note ? `<div class="ex-note">${esc(e.note)}</div>` : ''
      return `<div class="ex"><div class="ex-row"><div class="ex-n">${esc(name)}${part}</div><div class="ex-s">${esc(scheme(e, unit))}</div></div>${note}</div>`
    }).join('')
    return u.length > 1
      ? `<div class="ss"><div class="ss-tag">${esc(t('Superset'))}</div><div class="ss-items">${items}</div></div>`
      : items
  }).join('')
  const count = exCount(r.ex.length)
  return `<section class="routine">
    <div class="r-head"><h2>${esc(r.name)}</h2><span class="r-count">${esc(count)}</span></div>
    <div class="ex-list">${rows || `<div class="ex empty">${esc(t('No exercises yet.'))}</div>`}</div>
  </section>`
}

function weekHTML(S) {
  const rows = WEEK_ORDER.map(d => {
    const r = S.routines.find(x => x.id === S.week?.[d])
    const val = r ? esc(r.name) : `<span class="rest">${esc(t('Rest'))}</span>`
    return `<div class="w-row"><div class="w-day">${esc(t(DAYN[d]))}</div><div class="w-r">${val}</div></div>`
  }).join('')
  return `<div class="week">${rows}</div>`
}

/** Full self-contained HTML for the print/PDF view. */
export function planPrintHTML(S, owner) {
  const unit = S.unit || 'kg'
  const routines = (S.routines || []).filter(r => r.ex && r.ex.length)
  const body = routines.length
    ? routines.map(r => routineHTML(r, unit)).join('')
    : `<p class="none">${esc(t('No routines yet.'))}</p>`
  const sub = [owner, todayISO()].filter(Boolean).map(esc).join(' · ')
  return `<!doctype html><html><head><meta charset="utf-8">
<title>${esc(t('Weekly Training Plan'))}</title>
<style>
  @page { margin: 16mm 15mm; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body {
    margin: 0; color: #16181d; background: #fff;
    font: 14px/1.5 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-variant-numeric: tabular-nums;
  }
  .doc { max-width: 720px; margin: 0 auto; }
  header { border-bottom: 2px solid #16181d; padding-bottom: 12px; margin-bottom: 20px; }
  header .kicker { font-size: 11px; letter-spacing: .14em; text-transform: uppercase; color: #6a7a3a; font-weight: 700; }
  header h1 { font-size: 27px; letter-spacing: -.02em; margin: 3px 0 0; }
  header .sub { color: #6b7180; font-size: 13px; margin-top: 4px; }

  h3.block { font-size: 12px; letter-spacing: .1em; text-transform: uppercase; color: #8a90a0; margin: 0 0 8px; font-weight: 700; }

  .week { border: 1px solid #e4e6ec; border-radius: 10px; overflow: hidden; margin-bottom: 26px; break-inside: avoid; page-break-inside: avoid; }
  .w-row { display: flex; align-items: baseline; padding: 8px 14px; border-top: 1px solid #eef0f4; }
  .w-row:first-child { border-top: 0; }
  .w-day { width: 116px; font-weight: 600; color: #16181d; flex: none; }
  .w-r { text-transform: capitalize; }
  .rest, .w-r .rest { color: #a2a8b6; text-transform: none; }

  .routine { break-inside: avoid; page-break-inside: avoid; margin-bottom: 20px; padding: 14px 16px; border: 1px solid #e4e6ec; border-radius: 12px; }
  .r-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; border-bottom: 1px solid #eef0f4; padding-bottom: 8px; margin-bottom: 8px; break-after: avoid; page-break-after: avoid; }
  .r-head h2 { font-size: 18px; letter-spacing: -.01em; margin: 0; text-transform: capitalize; }
  .r-count { font-size: 12px; color: #8a90a0; white-space: nowrap; }

  .ex-list { display: flex; flex-direction: column; }
  .ex { display: flex; flex-direction: column; padding: 6px 0; break-inside: avoid; page-break-inside: avoid; }
  .ex + .ex, .ss + .ex, .ex + .ss { border-top: 1px solid #f2f3f6; }
  .ex-row { display: flex; align-items: baseline; justify-content: space-between; gap: 14px; }
  .ex-n { text-transform: capitalize; font-weight: 500; }
  .ex-n .part { text-transform: capitalize; color: #9aa0ae; font-weight: 400; font-size: 12px; margin-left: 8px; }
  .ex-s { color: #3d424e; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .ex-note { color: #6a7080; font-size: 12px; margin-top: 2px; }
  .ex.empty, .none { color: #a2a8b6; }

  .ss { break-inside: avoid; page-break-inside: avoid; border-left: 3px solid #cfe08a; padding-left: 12px; margin: 4px 0; }
  .ss-tag { font-size: 10px; letter-spacing: .08em; text-transform: uppercase; color: #6a7a3a; font-weight: 700; padding-top: 4px; }
  .ss .ex:first-of-type { padding-top: 2px; }

  footer { margin-top: 26px; padding-top: 10px; border-top: 1px solid #eef0f4; color: #a2a8b6; font-size: 11px; text-align: center; }
</style></head>
<body><div class="doc">
  <header>
    <div class="kicker">openGym</div>
    <h1>${esc(t('Weekly Training Plan'))}</h1>
    ${sub ? `<div class="sub">${sub}</div>` : ''}
  </header>
  <h3 class="block">${esc(t('Week schedule'))}</h3>
  ${weekHTML(S)}
  <h3 class="block">${esc(t('Routines'))}</h3>
  ${body}
  <footer>${esc(t('Made with openGym'))} · opengym.duarte-santos.ch</footer>
</div></body></html>`
}

/**
 * Render the plan and open the browser's print dialog (→ Save as PDF).
 * Uses a hidden iframe so we never navigate away or trip a popup blocker.
 */
export function printPlan(S, owner) {
  const ifr = document.createElement('iframe')
  ifr.setAttribute('aria-hidden', 'true')
  ifr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;'
  document.body.appendChild(ifr)
  const cleanup = () => { try { ifr.remove() } catch (e) { /* */ } }
  const run = () => {
    const w = ifr.contentWindow
    if (!w) { cleanup(); return }
    w.onafterprint = cleanup
    setTimeout(cleanup, 60000)   // safety net if afterprint never fires
    w.focus()
    try { w.print() } catch (e) { cleanup() }
  }
  const doc = ifr.contentWindow.document
  doc.open(); doc.write(planPrintHTML(S, owner)); doc.close()
  // Give the iframe a tick to lay out before printing.
  if (doc.readyState === 'complete') setTimeout(run, 120)
  else ifr.onload = () => setTimeout(run, 120)
}
