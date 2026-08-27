// Per-exercise rows for the Strength view: best estimated 1RM from the user's own logged
// sets, plus the strongest retained session estimate under the 14-day plateau / 28-day
// half-life / 0.5 floor model. The body map keeps the per-muscle model;
// the exercise list deliberately reads per-exercise, so an old exercise shows its own
// decline even when its muscle is kept fresh by other work. Muscle mapping is
// catalogue-first (EXIDX), exactly like the fatigue/strength maps, falling back to the
// logged snapshot (muscleWeights) for exercises no longer in the catalogue.
import { best1RM, e1rmSeries } from './onerm.js'
import { STRENGTH_FULL_MS, STRENGTH_HALF_LIFE_MS, STRENGTH_FLOOR, halfLifeDecay } from './recovery.js'
import { musclesOf } from './muscles.js'
import { EXIDX } from './exercises.js'
import { exerciseNameFor } from './i18n-core.js'

const round1 = value => Math.round(value * 10) / 10

// Same retained-strength curve the muscle map uses, applied to one exercise's age.
function strengthFromAge(ageMs) {
  if (!Number.isFinite(ageMs)) return null
  if (ageMs < 0) return 1
  if (ageMs <= STRENGTH_FULL_MS) return 1
  return Math.max(STRENGTH_FLOOR, halfLifeDecay(ageMs - STRENGTH_FULL_MS, STRENGTH_HALF_LIFE_MS))
}

function snapshotWeights(entry) {
  const catalogue = entry && typeof entry === 'object' ? EXIDX[entry.id] : null
  if (catalogue) {
    const weights = musclesOf(catalogue)
    if (Object.keys(weights).length) return weights
  }
  const direct = entry && typeof entry === 'object'
    ? (entry.muscleWeights || entry.muscleSnapshot?.muscleWeights)
    : null
  if (direct && typeof direct === 'object' && !Array.isArray(direct) && Object.keys(direct).length) {
    return direct
  }
  return musclesOf(entry)
}

// Highest-weight muscle of an exercise - used for the primary/secondary badge and the
// per-muscle link, not for the decay (the exercise's own decay is what the row shows).
export function primaryMuscleOf(entry) {
  const weights = snapshotWeights(entry)
  let best = null
  for (const [slug, weight] of Object.entries(weights)) {
    if (!best || weight > best.weight) best = { slug, weight }
  }
  return best
}

function resolvedExerciseName(entry) {
  // Imported history often has no name snapshot (entries are { id, sets, topW }) - the
  // catalogue (or the registered custom) is the canonical name source.
  const ex = entry && typeof entry === 'object' ? EXIDX[entry.id] : null
  if (ex?.n) return exerciseNameFor(ex)
  if (entry?.muscleSnapshot?.n) return entry.muscleSnapshot.n
  return entry && typeof entry === 'object' && entry.n ? entry.n : null
}

function firstEntryWithId(S, id) {
  for (const workout of S?.workouts || []) {
    const entry = (workout.entries || []).find(e => e.id === id)
    if (entry) return entry
  }
  return null
}

function adaptiveMetrics(S, id, now) {
  if (!Number.isFinite(now)) return null
  const best = best1RM(S, id)
  if (!best) return null
  let current = null
  for (const point of e1rmSeries(S, id)) {
    const retention = strengthFromAge(Math.max(0, now - point.t))
    if (retention === null) continue
    const retained = point.y * retention
    if (current === null || retained > current) current = retained
  }
  if (current === null) return null
  return {
    best,
    current: round1(current),
    decay: Math.min(1, Math.max(STRENGTH_FLOOR, current / best.est)),
  }
}

/**
 * Strength rows for every exercise with an estimate: best estimated 1RM (work sets only,
 * warm-ups excluded), the estimate's date, the exercise's primary muscle, and the strongest
 * retained session estimate. `decay` is the retained-current/raw-best display ratio.
 * Sorted by expected current 1RM, strongest first. Exercises without a usable estimate are
 * omitted - a made-up number is worse than no number.
 */
export function strengthExerciseRows(S, now) {
  if (!Number.isFinite(now)) return []
  const workouts = S?.workouts || []
  const ids = [...new Set(workouts.flatMap(w => (w.entries || []).map(e => e.id)).filter(id => id != null && id !== ''))]
  const rows = []
  for (const id of ids) {
    const metrics = adaptiveMetrics(S, id, now)
    if (!metrics) continue
    const { best, current, decay } = metrics
    const entry = firstEntryWithId(S, id)
    rows.push({
      id,
      name: resolvedExerciseName(entry) || id,
      est: best.est,
      estDate: best.d,
      primary: primaryMuscleOf(entry) ? primaryMuscleOf(entry).slug : null,
      decay,
      current,
    })
  }
  return rows.sort((a, b) => b.current - a.current || String(a.name).localeCompare(String(b.name)))
}

/**
 * Strength rows for the exercises whose logged snapshot includes `slug` (primary 1 /
 * secondary 0.4 badge), each with the exercise's adaptive retained current 1RM - the
 * tapped muscle filters the list, the row still speaks for the exercise.
 */
export function strengthExerciseRowsForMuscle(S, now, slug) {
  if (!Number.isFinite(now)) return []
  const workouts = S?.workouts || []
  const metrics = new Map(strengthExerciseRows(S, now).map(row => [row.id, row]))
  const seen = new Map()
  for (const workout of workouts) {
    for (const entry of workout.entries || []) {
      if (seen.has(entry.id)) continue
      const weights = snapshotWeights(entry)
      const weight = weights[slug]
      if (!weight) continue
      const metric = metrics.get(entry.id)
      if (!metric) continue
      const primary = primaryMuscleOf(entry)
      seen.set(entry.id, {
        id: entry.id,
        name: resolvedExerciseName(entry) || entry.id,
        weight,
        primary: primary ? primary.slug : null,
        est: metric.est,
        estDate: metric.estDate,
        decay: metric.decay,
        current: metric.current,
      })
    }
  }
  return [...seen.values()].sort((a, b) => b.current - a.current || String(a.name).localeCompare(String(b.name)))
}
