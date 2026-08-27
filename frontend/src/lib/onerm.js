import { modeForSet, phaseForSet } from './workout-model.js'
// Estimated one-rep max (issue #18).
//
// Deliberately knows nothing about the exercise database: an estimate needs a weight AND a
// rep count from an authoritative reps-mode work row. Cardio and timed rows are rejected by
// workout-model mode resolution rather than by exercise identity.
//
// Formulas are the usual submaximal-load estimators. Epley is the default because it is the
// one most lifters have seen; all of them agree closely at low reps and diverge as reps rise,
// which is exactly why REP_CAP exists.

// Above this many reps an estimate says more about work capacity than about maximal strength,
// and the formulas disagree by double digits. Refusing to guess beats printing a fantasy.
export const REP_CAP = 12

export const FORMULAS = {
  // Epley 1985 — w · (1 + r/30)
  epley: (w, r) => w * (1 + r / 30),
  // Brzycki 1993 — w · 36/(37 − r); undefined at r ≥ 37, but REP_CAP is far below that
  brzycki: (w, r) => w * 36 / (37 - r),
  // Lombardi 1989 — w · r^0.10
  lombardi: (w, r) => w * Math.pow(r, 0.1)
}
export const DEFAULT_FORMULA = 'epley'

// Estimate a 1RM from one set. Returns null for anything it cannot honestly answer:
// missing/zero/negative load, no reps, non-finite input, or more reps than REP_CAP.
// A single rep is not an estimate — it is the measurement — and comes back unchanged.
export function estimate1RM(w, r, formula = DEFAULT_FORMULA) {
  const weight = Number(w)
  const reps = Number(r)
  if (!isFinite(weight) || !isFinite(reps)) return null
  if (weight <= 0 || reps < 1) return null
  if (reps > REP_CAP) return null
  const fn = FORMULAS[formula] || FORMULAS[DEFAULT_FORMULA]
  const est = reps === 1 ? weight : fn(weight, Math.round(reps))
  if (!isFinite(est) || est <= 0) return null
  return Math.round(est * 10) / 10
}

const UNIT_KEYS = ['unit', 'u', 'weightUnit', 'weight_unit', 'loadUnit']

function normalizedWeightUnit(value) {
  const token = String(value ?? '').trim().toLowerCase()
  if (['kg', 'kgs', 'kilogram', 'kilograms'].includes(token)) return 'kg'
  if (['lb', 'lbs', 'pound', 'pounds'].includes(token)) return 'lb'
  return null
}

function explicitWeightUnit(...records) {
  for (const record of records) {
    if (!record || typeof record !== 'object') continue
    for (const key of UNIT_KEYS) {
      const value = record[key]
      if (value !== undefined && value !== null && String(value).trim() !== '') return value
    }
  }
  return undefined
}

function compatibleUnit(set, entry, workout, profileUnit) {
  const stamp = explicitWeightUnit(set, entry, workout)
  if (stamp === undefined) return true
  const expected = normalizedWeightUnit(profileUnit)
  return expected !== null && normalizedWeightUnit(stamp) === expected
}

// Best estimate out of one workout entry's completed sets.
// `topW` is ignored on purpose: it records the working weight a user confirmed after the
// exercise, with no rep count attached, so it cannot produce an estimate.
export function bestSetOf(entry, formula = DEFAULT_FORMULA, options = {}) {
  let best = null
  ;(entry?.sets || []).forEach(s => {
    if (s?.done !== true || phaseForSet(s) !== 'work') return
    if (modeForSet(s, entry?.target || entry) !== 'reps') return
    if (!compatibleUnit(s, entry, options.workout, options.unit)) return
    const est = estimate1RM(s.w, s.r, formula)
    if (est !== null && (!best || est > best.est)) best = { est, w: Number(s.w), r: Math.round(Number(s.r)) }
  })
  return best
}

function bestSetOfEntries(entries, formula, options) {
  let best = null
  for (const entry of entries || []) {
    const candidate = bestSetOf(entry, formula, options)
    if (candidate && (!best || candidate.est > best.est)) best = candidate
  }
  return best
}

function timestampOf(workout) {
  const rawStart = workout?.start
  const start = Number(rawStart)
  if (rawStart !== null && rawStart !== undefined && String(rawStart).trim() !== ''
    && typeof rawStart !== 'boolean' && Number.isFinite(start)) return start
  const rawDate = workout?.d
  if (typeof rawDate !== 'string' || rawDate.trim() === '') return null
  const date = new Date(rawDate).getTime()
  return Number.isFinite(date) ? date : null
}

// One point per workout in which the exercise produced an estimate — feeds the trend chart.
// Chronological by workout timestamp, with source order retained for timestamp ties.
export function e1rmSeries(S, exId, formula = DEFAULT_FORMULA) {
  const pts = []
  if (exId == null || exId === '') return pts
  ;(S?.workouts || []).forEach((workout, order) => {
    const timestamp = timestampOf(workout)
    if (timestamp === null) return
    const entries = (workout?.entries || []).filter(entry => entry?.id === exId)
    const best = bestSetOfEntries(entries, formula, { unit: S?.unit, workout })
    if (best) pts.push({ t: timestamp, d: workout.d, y: best.est, w: best.w, r: best.r, order })
  })
  return pts
    .sort((a, b) => a.t - b.t || a.order - b.order)
    .map(({ order, ...point }) => point)
}

// All-time best estimate for an exercise, with the set and date it came from — the source
// matters, because "142.5 kg est. from 100×10" is a very different claim from "from 140×1".
export function best1RM(S, exId, formula = DEFAULT_FORMULA) {
  let best = null
  e1rmSeries(S, exId, formula).forEach(p => { if (!best || p.y > best.est) best = { est: p.y, w: p.w, r: p.r, d: p.d, t: p.t } })
  return best
}

// Did this workout beat every estimate that came before it? Used for the finish summary,
// so it compares against history that does not yet contain `w`.
export function is1RMRecord(S, exId, entry, formula = DEFAULT_FORMULA) {
  if (exId == null || exId === '') return null
  const entries = Array.isArray(entry) ? entry : [entry]
  const now = bestSetOfEntries(entries, formula, { unit: S?.unit })
  if (!now) return null
  const prev = best1RM(S, exId, formula)
  return !prev || now.est > prev.est ? { ...now, prev: prev ? prev.est : 0 } : null
}
