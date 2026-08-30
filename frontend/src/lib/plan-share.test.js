import { describe, expect, it } from 'vitest'
import { buildPlanBundle, mergePlan, parsePlan } from './plan-share.js'

const stateFixture = (lang = 'en') => ({
  unit: 'kg', lang,
  workouts: [{ id: 'private' }], bodyweight: [{ w: 80 }], settings: { secret: true }, _ts: 9,
  week: { 1: 'r1', 5: 'r2' },
  routines: [
    { id: 'r1', name: ' Push ', emoji: 'barbell', prog: 'linear', ex: [
      { id: '0025', sets: 3, mode: 'reps', reps: 5, weight: 100, note: 'Pause', sg: 's1', inc: 2.5, warmupSets: 2, intensifier: { type: 'dropset', count: 2, pct: 20 } },
      { id: '0025', sets: 2, mode: 'reps', reps: 8, weight: 80, note: 'Tempo', sg: 's1' },
      { id: '0001', sets: 3, mode: 'reps', reps: 12, bodyweight: true, side: true, prog: 'double', repsMin: 8, repsMax: 12 },
      { id: '0025', sets: 2, mode: 'time', sec: 45, weight: 20, prog: 'time', inc: 5 },
      { id: 'c-cardio', sets: 4, mode: 'cardio', min: 3, speed: 9.5 },
    ] },
    { id: 'r2', name: 'Pull', emoji: 'pullup', prog: 'greyskull', ex: [
      { id: '0652', sets: 3, mode: 'reps', reps: 6, weight: 60, intensifier: { type: 'restpause', totalReps: 12, restSec: 15 } },
    ] },
  ],
  customEx: [
    { id: 'c-cardio', n: 'Rower Δ', bp: 'cardio', desc: 'Zügig', eq: 'machine', custom: true, tg: 'cardio', sm: [], muscleGroups: ['legs'], img: 'private.png', gif: 'private.gif' },
    { id: 'c-unused', n: 'Unused', bp: 'chest', desc: 'private' },
  ],
})

const wireProjection = bundle => {
  const { exported, dropped, routineCount, exerciseCount, scheduledDays, sourceUnit, destinationUnit, ...wire } = bundle
  return wire
}

const valid = overrides => ({
  opengym_plan: 1,
  exported: '2026-08-27',
  name: 'Plan',
  unit: 'kg',
  week: { 1: 'r' },
  routines: [{ id: 'r', name: 'Routine', emoji: 'barbell', ex: [{ id: '0025', sets: 3, mode: 'reps', reps: 5, weight: 100 }] }],
  customEx: [],
  ...overrides,
})

const expectRejectedWithoutMutation = raw => {
  const destination = { unit: 'kg', routines: [{ id: 'local', name: 'Local', ex: [] }], customEx: [], week: { 2: 'local' }, dayPlan: { '2026-08-27': 'local' } }
  const before = structuredClone(destination)
  let rejection
  try { parsePlan(raw, 'kg') } catch (error) { rejection = error }
  if (!rejection) throw new Error('Expected parser rejection')
  expect(destination).toEqual(before)
}

describe('plan-share v1 wire contract', () => {
  it('round-trips the exact allowlisted projection without changing occurrence identity or locale data', () => {
    const state = stateFixture()
    state.routines[0].ex[0].note = 'Pause – fünf Sekunden'
    const first = buildPlanBundle(state, ' Mélanie’s plan ')
    const second = buildPlanBundle(state, ' Mélanie’s plan ')
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    expect(Object.keys(first)).toEqual(['opengym_plan', 'exported', 'name', 'unit', 'week', 'routines', 'customEx'])
    expect(first).not.toHaveProperty('workouts')
    expect(first.name).toBe('Mélanie’s plan')
    expect(first.routines[0].name).toBe('Push')
    expect(first.routines[0].ex.map(e => e.id)).toEqual(['0025', '0025', '0001', '0025', 'c-cardio'])
    expect(first.routines[0].ex.map(e => e.mode)).toEqual(['reps', 'reps', 'reps', 'time', 'cardio'])
    expect(first.customEx).toEqual([{ id: 'c-cardio', n: 'Rower Δ', bp: 'cardio', desc: 'Zügig' }])
    const parsed = parsePlan(JSON.stringify(first), 'kg')
    expect(parsed.dropped).toBe(0)
    expect(wireProjection(parsed)).toEqual(wireProjection(first))
  })

  it('is locale-neutral for the same logical plan', () => {
    const en = buildPlanBundle(stateFixture('en'), 'Plan Δ')
    const de = buildPlanBundle(stateFixture('de'), 'Plan Δ')
    expect(wireProjection(de)).toEqual(wireProjection(en))
    expect(JSON.stringify(en)).not.toMatch(/100,0|barbell bench press/i)
  })

  it('converts load-bearing values once across units and leaves timed/cardio values alone', () => {
    const parsed = parsePlan(buildPlanBundle(stateFixture(), 'Plan'), 'lb')
    const ex = parsed.routines[0].ex
    expect(ex[0]).toMatchObject({ weight: 220.5, inc: 5.5, reps: 5, sets: 3 })
    expect(ex[3]).toMatchObject({ sec: 45, weight: 44.1, inc: 5 })
    expect(ex[4]).toMatchObject({ min: 3, speed: 9.5 })
    expect(parsePlan(buildPlanBundle(stateFixture(), 'Plan'), 'lb')).toEqual(parsed)

    const back = parsePlan(valid({ unit: 'lb', routines: [{ id: 'r', name: 'R', ex: [{ id: '0025', sets: 3, mode: 'reps', reps: 5, weight: 220.5, inc: 5.5 }] }] }), 'kg')
    expect(back.routines[0].ex[0]).toMatchObject({ weight: 100, inc: 2.5 })
  })

  it('omits stale cardio increments from canonical output while retaining timed increments', () => {
    const state = stateFixture()
    state.routines[0].ex[4].inc = 5

    const wire = buildPlanBundle(state, 'Plan')
    expect(wire.routines[0].ex[3]).toMatchObject({ mode: 'time', inc: 5 })
    expect(wire.routines[0].ex[4]).toEqual({ id: 'c-cardio', sets: 4, mode: 'cardio', min: 3, speed: 9.5 })
    expect(parsePlan(wire, 'kg').routines[0].ex[4]).toEqual(wire.routines[0].ex[4])
  })

  it('accepts only safe legacy unit paths', () => {
    const { unit: ignoredUnit, ...weightless } = valid({ routines: [{ id: 'r', name: 'R', ex: [
      { id: '0025', sets: 3, mode: 'reps', reps: 5, weight: 0 },
      { id: '0025', sets: 1, mode: 'time', sec: 45, inc: 5 },
      { id: 'c-cardio', sets: 1, min: 20, speed: 8 },
    ] }], customEx: [{ id: 'c-cardio', n: 'Run', bp: 'cardio' }] })
    expect(parsePlan(weightless, 'kg').sourceUnit).toBe(null)
    expect(() => parsePlan({ ...weightless, customEx: [], routines: [{ ...weightless.routines[0], ex: [{ id: '0025', sets: 3, reps: 5, weight: 1 }] }] }, 'kg')).toThrow(/source unit/i)
    const { unit: ignoredAliasUnit, ...withAlias } = valid({ weightUnit: 'lbs' })
    expect(parsePlan(withAlias, 'kg').sourceUnit).toBe('lb')
    for (const raw of [valid({ unit: 'kg', weightUnit: 'lb' }), valid({ unit: 'stone' }), valid({ unit: 'kg?' }), valid({ unit: '' })]) {
      expect(() => parsePlan(raw, 'kg')).toThrow(/unit/i)
    }
    expect(() => parsePlan(valid({ unit: 'lbs' }), 'kg')).toThrow(/unit/i)
    expect(() => parsePlan(valid({ exported: '2026-02-31' }), 'kg')).toThrow(/date/i)
  })

  it('applies only the frozen warm-up and known-intensifier clamps', () => {
    const parsed = parsePlan(valid({ routines: [{ id: 'r', name: 'R', ex: [
      { id: '0025', sets: 3, mode: 'reps', reps: 5, warmupSets: 999, intensifier: { type: 'dropset', count: 0, pct: -5 } },
      { id: '0652', sets: 2, mode: 'reps', reps: 8, intensifier: { type: 'restpause' } },
    ] }] }), 'kg')
    expect(parsed.routines[0].ex[0]).toMatchObject({ warmupSets: 5, intensifier: { type: 'dropset', count: 1, pct: 5 } })
    expect(parsed.routines[0].ex[1].intensifier).toEqual({ type: 'restpause', totalReps: 1, restSec: 15 })
  })

  it('rejects bad versions, required collections and private root keys before mutation', () => {
    for (const version of [undefined, false, '1', 0, 2]) expectRejectedWithoutMutation(valid({ opengym_plan: version }))
    for (const key of ['routines', 'week', 'customEx']) {
      expectRejectedWithoutMutation({ ...valid(), [key]: undefined })
      expectRejectedWithoutMutation({ ...valid(), [key]: 'bad' })
    }
    for (const key of ['workouts', 'bodyweight', 'active', '_ts', 'dayPlan', 'exNotes', 'settings', 'programmes', 'cycles', 'media']) {
      expectRejectedWithoutMutation({ ...valid(), [key]: [] })
    }
  })

  it('does not mistake a merge precondition failure for parser rejection', () => {
    expect(() => expectRejectedWithoutMutation(valid())).toThrow(/expected parser rejection/i)
  })

  it('rejects nested unknown/private fields, duplicate identities and invalid schedule references', () => {
    expectRejectedWithoutMutation(valid({ routines: [{ id: 'r', name: 'R', ex: [{ id: '0025', sets: 3, mode: 'reps', reps: 5, annotation: 'secret' }] }] }))
    expectRejectedWithoutMutation(valid({ routines: [{ id: 'r', name: 'R', ex: [] }, { id: 'r', name: 'Again', ex: [] }] }))
    expectRejectedWithoutMutation(valid({ customEx: [{ id: 'c', n: 'One', bp: 'chest' }, { id: 'c', n: 'Two', bp: 'back' }], routines: [{ id: 'r', name: 'R', ex: [{ id: 'c', sets: 1, mode: 'reps', reps: 5 }] }] }))
    expectRejectedWithoutMutation(valid({ customEx: [{ id: '0025', n: 'Collision', bp: 'chest' }] }))
    expectRejectedWithoutMutation(valid({ customEx: [{ id: 'c', n: 'Unused', bp: 'chest' }] }))
    expectRejectedWithoutMutation(valid({ week: { 7: 'r' } }))
    expectRejectedWithoutMutation(valid({ week: { 1: 'missing' } }))
    expectRejectedWithoutMutation(valid({ week: { 1: 3 } }))
  })

  it('strictly validates occurrence fields while preserving the documented normalizers', () => {
    const badOccurrences = [
      { id: '', sets: 3, mode: 'reps', reps: 5 },
      { id: '0025', sets: '3', mode: 'reps', reps: 5 },
      { id: '0025', sets: 3, mode: 'reps', reps: '3x5' },
      { id: '0025', sets: 3, mode: 'reps', reps: 5, weight: -1 },
      { id: '0025', sets: 3, mode: 'time', sec: 45, reps: 5 },
      { id: '0025', sets: 3, mode: 'cardio', min: 20, speed: 8, weight: 2 },
      { id: '0025', sets: 3, mode: 'other', reps: 5 },
      { id: '0025', sets: 3, mode: 'reps', reps: 5, prog: 'magic' },
      { id: '0025', sets: 3, mode: 'reps', reps: 5, bodyweight: 'yes' },
    ]
    for (const occurrence of badOccurrences) expectRejectedWithoutMutation(valid({ routines: [{ id: 'r', name: 'R', ex: [occurrence] }] }))

    const normalized = parsePlan(valid({ routines: [{ id: 'r', name: 'R', ex: [
      { id: '0025', sets: 3, mode: 'reps', reps: 5, warmupSets: 999, intensifier: { type: 'dropset', count: 0, pct: -5 } },
      { id: '0025', sets: 3, mode: 'reps', reps: 5, intensifier: { type: 'restpause' } },
      { id: '0025', sets: 3, mode: 'reps', reps: 5, intensifier: { type: 'unknown', private: true } },
    ] }] }), 'kg')
    expect(normalized.routines[0].ex[0]).toMatchObject({ warmupSets: 5, intensifier: { type: 'dropset', count: 1, pct: 5 } })
    expect(normalized.routines[0].ex[1].intensifier).toEqual({ type: 'restpause', totalReps: 1, restSec: 15 })
    expect(normalized.routines[0].ex[2].intensifier).toBeUndefined()
  })

  it('drops only unknown exercises and resolves legacy custom cardio mode from its definition', () => {
    const parsed = parsePlan(valid({ routines: [{ id: 'r', name: 'R', ex: [
      { id: '0025', sets: 3, reps: 5 },
      { id: 'c', sets: 1, min: 20, speed: 8 },
      { id: 'unknown', sets: 3, reps: 5 },
      { id: '0025', sets: 2, reps: 8 },
    ] }], customEx: [{ id: 'c', n: 'Bike', bp: 'cardio' }] }), 'kg')
    expect(parsed.dropped).toBe(1)
    expect(parsed.routines[0].ex.map(e => [e.id, e.mode])).toEqual([['0025', 'reps'], ['c', 'cardio'], ['0025', 'reps']])
  })

  it('resolves catalogue membership by exact own key for prototype-named ids', () => {
    const parsed = parsePlan(valid({
      routines: [{ id: 'r', name: 'R', ex: [
        { id: '0025', sets: 3, mode: 'reps', reps: 5 },
        { id: 'hasOwnProperty', sets: 2, mode: 'reps', reps: 8 },
        { id: 'toString', sets: 1, mode: 'reps', reps: 10 },
        { id: 'constructor', sets: 1, mode: 'reps', reps: 12 },
      ] }],
      customEx: [{ id: 'hasOwnProperty', n: 'Prototype press', bp: 'chest' }],
    }), 'kg')

    expect(parsed.dropped).toBe(2)
    expect(parsed.routines[0].ex.map(e => e.id)).toEqual(['0025', 'hasOwnProperty'])
  })

  it('exports minimal custom definitions and rejects excluded custom metadata', () => {
    const wire = buildPlanBundle(stateFixture(), 'Plan')
    expect(Object.keys(wire.customEx[0])).toEqual(['id', 'n', 'bp', 'desc'])
    for (const key of ['eq', 'custom', 'tg', 'sm', 'muscleGroups', 'primaries', 'secondaries', 'img', 'gif', 'media', 'video', 'url', 'cues', 'annotation']) {
      expectRejectedWithoutMutation(valid({ customEx: [{ id: 'c', n: 'Custom', bp: 'chest', [key]: 'private' }], routines: [{ id: 'r', name: 'R', ex: [{ id: 'c', sets: 1, mode: 'reps', reps: 5 }] }] }))
    }
  })
})

describe('plan merge identity and conflicts', () => {
  const destination = () => ({
    unit: 'kg',
    routines: [{ id: 'local-r', name: 'Push', ex: [] }],
    customEx: [{ id: 'local-c', n: ' rower Δ ', bp: 'cardio', desc: 'Keep local' }],
    week: { 2: 'local-r', 4: 'local-r' },
    dayPlan: { '2026-08-30': 'local-r' },
  })

  it('appends routines, reuses custom identity without overwrite and preserves schedule policy', () => {
    const parsed = parsePlan(buildPlanBundle(stateFixture(), 'Plan'), 'kg')
    const state = destination()
    const weekBefore = structuredClone(state.week)
    const dayBefore = structuredClone(state.dayPlan)
    const customBefore = structuredClone(state.customEx)
    const first = mergePlan(state, parsed, { schedule: false, destinationUnit: 'kg' })
    expect(state.routines.slice(1).map(r => r.name)).toEqual(['Push', 'Pull'])
    expect(new Set(state.routines.slice(1).map(r => r.id)).size).toBe(2)
    expect(state.routines[1].ex.map(e => e.id)).toEqual(['0025', '0025', '0001', '0025', 'local-c'])
    expect(state.customEx).toHaveLength(1)
    expect(state.customEx).toEqual(customBefore)
    expect(state.week).toEqual(weekBefore)
    expect(state.dayPlan).toEqual(dayBefore)
    expect(first.routineIdMap).toMatchObject({ r1: state.routines[1].id, r2: state.routines[2].id })
    expect(first.customIdMap).toEqual({ 'c-cardio': 'local-c' })

    mergePlan(state, parsed, { schedule: true, destinationUnit: 'kg' })
    expect(Object.keys(state.week).sort()).toEqual(['1', '5'])
    expect(state.dayPlan).toEqual(dayBefore)
    expect(state.routines).toHaveLength(5)
    expect(state.customEx).toHaveLength(1)
  })

  it('derives receiver-local markers only when creating a custom exercise', () => {
    const raw = valid({
      customEx: [{ id: 'source-custom', n: 'Shared press', bp: 'chest', desc: 'Portable setup' }],
      routines: [{ id: 'r', name: 'R', ex: [{ id: 'source-custom', sets: 3, mode: 'reps', reps: 8 }] }],
    })
    expect(Object.keys(raw.customEx[0])).toEqual(['id', 'n', 'bp', 'desc'])

    const state = destination()
    const merged = mergePlan(state, parsePlan(raw, 'kg'), { schedule: false, destinationUnit: 'kg' })
    expect(state.customEx.find(ex => ex.id === merged.customIdMap['source-custom'])).toEqual({
      id: merged.customIdMap['source-custom'],
      n: 'Shared press',
      bp: 'chest',
      desc: 'Portable setup',
      custom: true,
      eq: 'custom',
    })
  })

  it('rejects source custom name/body-part conflicts and a stale preview before mutation', () => {
    const conflict = valid({
      customEx: [{ id: 'c1', n: 'Same', bp: 'chest' }, { id: 'c2', n: ' same ', bp: 'chest' }],
      routines: [{ id: 'r', name: 'R', ex: [{ id: 'c1', sets: 1, mode: 'reps', reps: 5 }, { id: 'c2', sets: 1, mode: 'reps', reps: 6 }] }],
    })
    expect(() => parsePlan(conflict, 'kg')).toThrow(/conflict/i)

    const parsed = parsePlan(buildPlanBundle(stateFixture(), 'Plan'), 'lb')
    const state = destination()
    const before = structuredClone(state)
    expect(() => mergePlan(state, parsed, { schedule: true, destinationUnit: 'lb' })).toThrow(/unit changed/i)
    expect(state).toEqual(before)
    expect(() => mergePlan({ ...state, unit: 'lb' }, parsed, { schedule: true, destinationUnit: 'kg' })).toThrow(/unit changed/i)
  })
})
