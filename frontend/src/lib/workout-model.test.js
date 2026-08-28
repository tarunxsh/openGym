import { describe, it, expect } from 'vitest'
import {
  phaseForSet, isWarmupRow, modeForSet, modeForEntry,
  normalizePhaseList, isWarmupOnlyTarget,
  normalizePlannedSet, normalizeLoggedSet, normalizeEntry,
  setType, isDropSet, isRestPauseSet, dropsOf, clustersOf, extraVolumeOf,
  addDrop, addCluster, removeDropAt, removeClusterAt, setDropAt, setClusterAt,
  nextDropWeight, nextBurstReps, splitBurstReps,
  applyPhaseSettings, phaseWorkWeight, resolvePhaseLoad,
} from './workout-model.js'

describe('phaseForSet / isWarmupRow', () => {
  it('reads both the explicit phase and the legacy boolean', () => {
    expect(isWarmupRow({ phase: 'warmup' })).toBe(true)
    expect(isWarmupRow({ warmup: true })).toBe(true)
    expect(isWarmupRow({ phase: 'work' })).toBe(false)
    expect(isWarmupRow({})).toBe(false)
  })

  it('gives an explicit canonical phase precedence over the legacy boolean and normalizes aliases', () => {
    expect(phaseForSet({ phase: ' WORK ', warmup: true })).toBe('work')
    expect(phaseForSet({ phase: ' Warm_Up ' })).toBe('warmup')
    expect(phaseForSet({ phase: 'warm-up' })).toBe('warmup')
  })
})

describe('phase normalization', () => {
  it('normalizes selected phase aliases without inventing phases from unknown values', () => {
    expect(normalizePhaseList([' Warm-Up ', 'work', 'warm_up', 'unknown'])).toEqual(['warmup', 'work'])
    expect(normalizePhaseList(undefined)).toBeNull()
    expect(isWarmupOnlyTarget({ phases: ['warm-up'] })).toBe(true)
    expect(isWarmupOnlyTarget({ phases: ['warmup', 'work'] })).toBe(false)
  })

  it('canonicalizes planned and logged writes without mutating or dropping legacy fields', () => {
    const planned = { phase: ' Warm-Up ', note: 'keep', target: { reps: 8 } }
    const logged = { warmup: true, w: 20, r: 8, done: true, note: 'keep' }

    expect(normalizePlannedSet(planned)).toEqual({
      phase: 'warmup', note: 'keep', target: { reps: 8, phase: 'warmup' },
    })
    expect(normalizeLoggedSet(logged)).toEqual({ ...logged, phase: 'warmup' })
    expect(planned.target.phase).toBeUndefined()
    expect(logged.phase).toBeUndefined()
  })

  it('does not label an authoritative warm-up-only planned block as work', () => {
    expect(normalizePlannedSet({ target: { phases: ['warm-up'], reps: 8 } })).toEqual({
      phase: 'warmup', target: { phases: ['warm-up'], reps: 8, phase: 'warmup' },
    })
  })

  it('migrates mixed legacy entries row by row and survives JSON persistence readback', () => {
    const legacy = {
      id: 'bench', note: 'keep', target: { mode: 'reps' },
      sets: [
        { warmup: true, w: 20, r: 8, done: true },
        { phase: 'WORK', w: 60, r: 5, done: true, type: 'dropset', drops: [{ w: 50, r: 5 }] },
      ],
    }

    const normalized = normalizeEntry(legacy)
    expect(normalized.note).toBe('keep')
    expect(normalized.target).toEqual({ mode: 'reps', phase: 'work' })
    expect(normalized.sets.map(set => set.phase)).toEqual(['warmup', 'work'])
    expect(normalized.sets[1].drops).toEqual([{ w: 50, r: 5 }])
    expect(JSON.parse(JSON.stringify(normalized))).toEqual(normalized)
    expect(legacy.target.phase).toBeUndefined()
  })
})

describe('setType / isDropSet / isRestPauseSet', () => {
  it('defaults to straight for anything without a recognised type', () => {
    expect(setType({})).toBe('straight')
    expect(setType({ type: 'nonsense' })).toBe('straight')
    expect(setType(null)).toBe('straight')
    expect(isDropSet({})).toBe(false)
    expect(isRestPauseSet({})).toBe(false)
  })

  it('recognises drop-set and rest-pause rows', () => {
    expect(setType({ type: 'dropset' })).toBe('dropset')
    expect(isDropSet({ type: 'dropset' })).toBe(true)
    expect(setType({ type: 'restpause' })).toBe('restpause')
    expect(isRestPauseSet({ type: 'restpause' })).toBe(true)
  })

  it('is a separate axis from warm-up — a row is not both at once by construction, but phase never leaks into type', () => {
    expect(setType({ phase: 'warmup', type: 'dropset' })).toBe('dropset')
    expect(isWarmupRow({ phase: 'warmup', type: 'dropset' })).toBe(true)
  })
})

describe('dropsOf / clustersOf', () => {
  it('only return rows for their own type', () => {
    const drop = { type: 'dropset', drops: [{ w: 80, r: 5 }] }
    const burst = { type: 'restpause', clusters: [{ r: 4, restSec: 15 }] }
    expect(dropsOf(drop)).toEqual([{ w: 80, r: 5 }])
    expect(clustersOf(drop)).toEqual([])
    expect(clustersOf(burst)).toEqual([{ r: 4, restSec: 15 }])
    expect(dropsOf(burst)).toEqual([])
  })

  it('is defensive about missing/malformed arrays', () => {
    expect(dropsOf({ type: 'dropset' })).toEqual([])
    expect(dropsOf({ type: 'dropset', drops: 'nope' })).toEqual([])
    expect(clustersOf(null)).toEqual([])
  })
})

describe('extraVolumeOf', () => {
  it('sums weight x reps across a drop-set\'s own drops', () => {
    const set = { type: 'dropset', w: 100, r: 5, drops: [{ w: 80, r: 5 }, { w: 60, r: 6 }] }
    expect(extraVolumeOf(set)).toBe(80 * 5 + 60 * 6)
  })

  it('is zero for rest-pause — its own r is already the total across every burst, so clusters are a breakdown, not extra volume', () => {
    const set = { type: 'restpause', w: 60, r: 20, clusters: [{ r: 10, restSec: 15 }, { r: 5, restSec: 15 }, { r: 3, restSec: 15 }, { r: 1, restSec: 15 }, { r: 1, restSec: 15 } ] }
    expect(extraVolumeOf(set)).toBe(0)
  })

  it('is zero for a straight or warm-up set', () => {
    expect(extraVolumeOf({ w: 100, r: 5 })).toBe(0)
    expect(extraVolumeOf({ phase: 'warmup', w: 20, r: 8 })).toBe(0)
  })
})

describe('addDrop / addCluster', () => {
  it('appends a drop and stamps the row as a drop-set', () => {
    const set = { w: 100, r: 5, done: true }
    const next = addDrop(set, { w: 80, r: 5 })
    expect(next.type).toBe('dropset')
    expect(next.drops).toEqual([{ w: 80, r: 5 }])
    expect(set.drops).toBeUndefined() // pure — the original row is untouched
    expect(addDrop(next, { w: 60, r: 4 }).drops).toEqual([{ w: 80, r: 5 }, { w: 60, r: 4 }])
  })

  it('appends a burst and stamps the row as a rest-pause set', () => {
    const set = { w: 60, r: 8, done: true }
    const next = addCluster(set, { r: 4, restSec: 15 })
    expect(next.type).toBe('restpause')
    expect(next.clusters).toEqual([{ r: 4, restSec: 15 }])
  })
})

describe('removeDropAt / removeClusterAt', () => {
  it('removes one entry by index, leaving the rest in place', () => {
    const set = { type: 'dropset', w: 100, r: 5, drops: [{ w: 80, r: 5 }, { w: 60, r: 5 }] }
    expect(removeDropAt(set, 0).drops).toEqual([{ w: 60, r: 5 }])
  })

  it('removes one burst by index', () => {
    const set = { type: 'restpause', w: 60, r: 8, clusters: [{ r: 4, restSec: 15 }, { r: 3, restSec: 15 }] }
    expect(removeClusterAt(set, 1).clusters).toEqual([{ r: 4, restSec: 15 }])
  })

  it('reverts the row to a straight set once its last drop/burst is removed', () => {
    const drop = { type: 'dropset', w: 100, r: 5, drops: [{ w: 80, r: 5 }] }
    expect(removeDropAt(drop, 0)).toEqual({ type: 'straight', w: 100, r: 5, drops: [] })
    expect(isDropSet(removeDropAt(drop, 0))).toBe(false)

    const burst = { type: 'restpause', w: 60, r: 8, clusters: [{ r: 4, restSec: 15 }] }
    expect(removeClusterAt(burst, 0)).toEqual({ type: 'straight', w: 60, r: 8, clusters: [] })
    expect(isRestPauseSet(removeClusterAt(burst, 0))).toBe(false)
  })
})

describe('setDropAt / setClusterAt', () => {
  it('patches one drop\'s fields, leaving the others untouched', () => {
    const set = { type: 'dropset', w: 100, r: 5, drops: [{ w: 80, r: 5 }, { w: 60, r: 5 }] }
    expect(setDropAt(set, 0, { w: 82.5 }).drops).toEqual([{ w: 82.5, r: 5 }, { w: 60, r: 5 }])
    expect(setDropAt(set, 1, { r: 6 }).drops).toEqual([{ w: 80, r: 5 }, { w: 60, r: 6 }])
  })

  it('patches one burst\'s reps', () => {
    const set = { type: 'restpause', w: 60, r: 8, clusters: [{ r: 4, restSec: 15 }] }
    expect(setClusterAt(set, 0, { r: 5 }).clusters).toEqual([{ r: 5, restSec: 15 }])
  })

  it('is a no-op for an index that does not exist', () => {
    const set = { type: 'dropset', w: 100, r: 5, drops: [{ w: 80, r: 5 }] }
    expect(setDropAt(set, 3, { w: 1 })).toBe(set)
  })
})

describe('nextDropWeight / nextBurstReps', () => {
  it('drops by the given percentage, rounded to the nearest .5', () => {
    expect(nextDropWeight(100, 20)).toBe(80)
    expect(nextDropWeight(80, 20)).toBe(64)
    expect(nextDropWeight(61, 10)).toBe(55)
  })

  it('defaults to 20% and never goes negative', () => {
    expect(nextDropWeight(100)).toBe(80)
    expect(nextDropWeight(0, 20)).toBe(0)
  })

  it('roughly halves the previous rep count, floored at 1', () => {
    expect(nextBurstReps(8)).toBe(4)
    expect(nextBurstReps(1)).toBe(1)
    expect(nextBurstReps(0)).toBe(1)
  })
})

describe('splitBurstReps', () => {
  it('splits a total into a descending, roughly-halving sequence that adds back up to it', () => {
    expect(splitBurstReps(12)).toEqual([6, 3, 2, 1])
    expect(splitBurstReps(6)).toEqual([3, 2, 1])
    expect(splitBurstReps(1)).toEqual([1])
  })

  it('every split sums exactly to the requested total', () => {
    for (const total of [1, 2, 3, 5, 7, 10, 15, 20, 33]) {
      expect(splitBurstReps(total).reduce((a, b) => a + b, 0)).toBe(total)
    }
  })

  it('is empty for zero or invalid input', () => {
    expect(splitBurstReps(0)).toEqual([])
    expect(splitBurstReps(-5)).toEqual([])
    expect(splitBurstReps(undefined)).toEqual([])
  })
})

describe('modeForSet / modeForEntry stay reps-mode for drop-sets and rest-pause sets', () => {
  it('infers reps mode from the row\'s own r field regardless of type', () => {
    expect(modeForSet({ type: 'dropset', w: 100, r: 5 })).toBe('reps')
    expect(modeForSet({ type: 'restpause', w: 60, r: 8 })).toBe('reps')
  })

  it('an entry mixing straight and drop-set rows still reads as one reps-mode entry', () => {
    const entry = { sets: [{ w: 100, r: 5 }, { type: 'dropset', w: 100, r: 5, drops: [{ w: 80, r: 5 }] }] }
    expect(modeForEntry(entry)).toBe('reps')
  })
})

describe('active phase settings', () => {
  it('rewrites only unfinished work rows and preserves completed rows by identity', () => {
    const completedWarmup = { phase: 'warmup', warmup: true, w: 20, r: 8, done: true, t: 10 }
    const completedWork = { phase: 'work', w: 50, r: 5, done: true, t: 20, effort: 2 }
    const entry = {
      id: 'bench',
      target: { mode: 'reps', sets: 2, reps: 5, weight: 50 },
      sets: [completedWarmup, completedWork, { phase: 'work', w: 50, r: 5, done: false, restSec: 90 }],
    }

    const updated = applyPhaseSettings(entry, 'work', { sets: 3, reps: 6, weight: 65, restSec: 90 })

    expect(updated.sets[0]).toBe(completedWarmup)
    expect(updated.sets[1]).toBe(completedWork)
    expect(updated.sets.slice(2)).toEqual([
      { phase: 'work', w: 65, r: 6, done: false, restSec: 90 },
      { phase: 'work', w: 65, r: 6, done: false, restSec: 90 },
    ])
    expect(updated.target).toMatchObject({ mode: 'reps', sets: 3, reps: 6, weight: 65 })
    expect(entry.sets).toHaveLength(3)
  })

  it('keeps retained rest settings and assigns the intended rest to new work rows', () => {
    const retained = { phase: 'work', w: 50, r: 5, done: false, restSec: 75, note: 'keep' }
    const updated = applyPhaseSettings({
      target: { mode: 'reps', sets: 1, reps: 5, weight: 50 }, sets: [retained],
    }, 'work', { sets: 2, reps: 5, weight: 50, restSec: 75 })

    expect(updated.sets).toEqual([
      { phase: 'work', w: 50, r: 5, done: false, restSec: 75, note: 'keep' },
      { phase: 'work', w: 50, r: 5, done: false, restSec: 75 },
    ])
  })

  it('never deletes completed rows when the requested count is lower', () => {
    const first = { phase: 'work', w: 50, r: 5, done: true }
    const second = { phase: 'work', w: 55, r: 5, done: true }
    const updated = applyPhaseSettings({ sets: [first, second, { phase: 'work', w: 55, r: 5, done: false }] }, 'work', { sets: 1, reps: 3, weight: 60 })
    expect(updated.sets).toEqual([first, second])
  })

  it('keeps completed rows in place when an earlier unfinished row is rebuilt', () => {
    const completedAfter = { phase: 'work', w: 65, r: 5, done: true, t: 30 }
    const updated = applyPhaseSettings({ sets: [
      { phase: 'work', w: 50, r: 5, done: false },
      completedAfter,
    ] }, 'work', { sets: 2, reps: 8, weight: 70 })

    expect(updated.sets).toEqual([
      { phase: 'work', w: 70, r: 8, done: false },
      completedAfter,
    ])
    expect(updated.sets[1]).toBe(completedAfter)
  })

  it('replaces stale measurement fields when rebuilding unfinished rows in another mode', () => {
    const updated = applyPhaseSettings({ sets: [{
      phase: 'work', mode: 'time', sec: 30, min: 2, speed: 8, w: 20, done: false, note: 'keep',
    }] }, 'work', { mode: 'reps', sets: 1, reps: 6, weight: 45 })

    expect(updated.sets).toEqual([{
      phase: 'work', mode: 'reps', w: 45, r: 6, done: false, note: 'keep',
    }])
  })

  it('resolves only load choices with an available positive basis', () => {
    expect(resolvePhaseLoad({ kind: 'fixed', weight: 42.5 })).toBe(42.5)
    expect(resolvePhaseLoad({ kind: 'e1rm', percent: 75 }, { e1rm: 103, increment: 2.5 })).toBe(77.5)
    expect(resolvePhaseLoad({ kind: 'workset', percent: 50 }, { workWeight: 85, increment: 2.5 })).toBe(42.5)
    expect(resolvePhaseLoad({ kind: 'e1rm', percent: 75 }, { e1rm: 0, increment: 2.5 })).toBeNull()
  })

  it('uses the highest current work-set load and falls back to the latest matching workout', () => {
    const history = [
      { entries: [{ id: 'bench', sets: [{ phase: 'work', w: 80, done: true }] }] },
      { entries: [{ id: 'bench', sets: [{ warmup: true, w: 90, done: true }, { phase: 'work', w: 85, done: true }] }] },
    ]

    expect(phaseWorkWeight({ id: 'bench', sets: [
      { phase: 'warmup', w: 100 },
      { phase: 'work', w: 70 },
      { w: 75 },
    ] }, history)).toBe(75)
    expect(phaseWorkWeight({ id: 'bench', sets: [] }, history)).toBe(85)
    expect(phaseWorkWeight({ id: 'squat', sets: [] }, history)).toBeNull()
  })
})
