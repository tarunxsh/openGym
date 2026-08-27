import { describe, expect, it } from 'vitest'
import { canConfirmImport, mergeImport, parseBodyweight, parseImport, parseWorkoutCSV } from './import-csv.js'

const CSV = [
  'Date,Exercise,Weight kg,Reps,Set Type',
  '2026-08-08,Bench Press,100,5,Warm-up',
  '2026.08.08,Bench Press,80,5,Working',
  '8 Aug 2026,Bench Press,80,5,Working',
  '2026/08/08,Bench Press,85,3,Working',
].join('\n')

describe('CSV warm-up provenance', () => {
  it('retains the imported warm-up phase and excludes it from topW', () => {
    const parsed = parseWorkoutCSV(CSV, { unit: 'kg' })
    const entry = parsed.workouts[0].entries[0]

    expect(parsed.warmups).toBe(1)
    expect(entry.sets).toEqual([
      { w: 100, r: 5, done: true, phase: 'warmup' },
      { w: 80, r: 5, done: true },
      { w: 80, r: 5, done: true },
      { w: 85, r: 3, done: true },
    ])
    expect(entry.topW).toBe(85)
  })
})

// gravl writes its units in parentheses ("Weight (kg)", "Set Duration (sec)"). Header text is
// normalised before it is matched, so the alias table has to hold the normalised form — an alias
// written with the parentheses can never match. Sample rows are from the gravl export in !21.
const GRAVL = [
  'Date,Start Date,Workout,Source,Workout Duration (min),Energy,Exercise,Superset,Set,Set Type,Reps,Weight (kg),Distance (km),Set Duration (sec),Incline,Steps,Effort,Workout Notes',
  '2026/01/01,1:11 PM,Push Day,,11,11,Chin Up,No,1,Normal,11,11,0,,,,Ideal,felt strong',
  '2026/01/22,2:22 PM,External Something,APP,21,22,Walking,No,0,Normal,0,0,0,22,,,,',
].join('\n')

describe('gravl export', () => {
  it('reads slash dates, parenthesised weight and per-set duration', () => {
    const parsed = parseWorkoutCSV(GRAVL, { unit: 'kg' })

    expect(parsed.skipped).toBe(0)
    expect(parsed.from).toBe('2026-01-01')
    expect(parsed.to).toBe('2026-01-22')

    const [lift, cardio] = parsed.workouts
    expect(lift.name).toBe('Push Day')
    expect(lift.entries[0].sets).toEqual([{ w: 11, r: 11, done: true }])

    // "Set Duration (sec)" is seconds, not minutes: read as `time` it would land as 22 minutes.
    expect(cardio.entries[0].sets).toEqual([{ min: 0.4, speed: 0, done: true }])
  })
})

const setsOf = parsed => parsed.workouts.flatMap(w => w.entries.flatMap(e => e.sets))

describe('strict import-boundary unit normalization', () => {
  it('converts mixed generic rows once and drops temporary provenance', () => {
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Weight,Weight Unit,Reps',
      '2026-01-01,Bench Press,135,lb,5',
      '2026-01-02,Bench Press,60,kg,5',
    ].join('\n'), { unit: 'kg' })
    expect(setsOf(parsed).map(s => s.w)).toEqual([61.2, 60])
    expect(parsed).toMatchObject({ destinationUnit: 'kg', mixedUnits: true, converted: true, unsafeRows: 0 })
    expect(setsOf(parsed).every(s => !('u' in s))).toBe(true)
  })

  it('retains same-unit precision and derives summaries from normalized work sets', () => {
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Weight,Weight Unit,Reps,Set Type',
      '2026-01-01,Bench Press,100.25,kg,5,Warm-up',
      '2026-01-01,Bench Press,135,lb,5,Working',
      '2026-01-01,Bench Press,60.25,kg,5,Working',
    ].join('\n'), { unit: 'kg' })
    const entry = parsed.workouts[0].entries[0]
    expect(entry.sets.map(s => s.w)).toEqual([100.25, 61.2, 60.25])
    expect(entry.topW).toBe(61.2)
    expect(parsed.workouts[0].vol).toBe(1108.5)
  })

  it('seeds merged weight suggestions from converted work sets, not heavier warm-ups', () => {
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Weight,Weight Unit,Reps,Set Type',
      '2026-01-01,Bench Press,225,lb,5,Warm-up',
      '2026-01-01,Bench Press,60,kg,5,Working',
    ].join('\n'), { unit: 'kg' })
    const state = { unit: 'kg', workouts: [], bodyweight: [], customEx: [], exWeights: {} }

    expect(parsed.workouts[0].entries[0].topW).toBe(60)
    expect(mergeImport(state, parsed)).toMatchObject({ added: 1 })
    expect(state.exWeights['0025']).toEqual({ w: 60, d: '2026-01-01' })
  })

  it('reads both FitNotes iOS weight columns per row and rejects contradictions', () => {
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Kind,Weight (kg),Weight (lbs),Reps',
      '2026-01-01,Bench Press,workout,60,,5',
      '2026-01-02,Bench Press,workout,,135,5',
      '2026-01-03,Bench Press,workout,60,135,5',
    ].join('\n'), { unit: 'lb' })
    expect(setsOf(parsed).map(s => s.w)).toEqual([132.3, 135])
    expect(parsed.unsafeRows).toBe(1)
    expect(parsed.unsafeReasons[0]).toMatch(/both kg and lb/i)
  })

  it('converts Hevy kg while preserving effort', () => {
    const parsed = parseWorkoutCSV([
      'title,start_time,end_time,exercise_title,set_index,set_type,weight_kg,reps,rpe',
      'Push,"12 Jan 2026, 18:00",,Bench Press (Barbell),0,normal,60,10,8',
    ].join('\n'), { unit: 'lb' })
    expect(setsOf(parsed)[0]).toMatchObject({ w: 132.3, r: 10, rpe: 8 })
  })

  it('rejects unknown, blank and malformed positive-weight provenance', () => {
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Weight,Weight Unit,Reps',
      '2026-01-01,Bench Press,60,stone,5',
      '2026-01-02,Bench Press,60,,5',
      '2026-01-03,Bench Press,60,kg?,5',
      '2026-01-04,Bench Press,0,,5',
    ].join('\n'), { unit: 'kg' })
    expect(setsOf(parsed)).toEqual([{ w: 0, r: 5, done: true }])
    expect(parsed.unsafeRows).toBe(3)
    expect(parsed.created).toBe(0)
    expect(canConfirmImport(parsed, 'kg')).toBe(true)
  })

  it('keeps Strong compatibility explicit and destination-scoped', () => {
    const parsed = parseWorkoutCSV([
      'Date,Workout Name,Exercise Name,Set Order,Weight,Reps',
      '2026-01-01,Push,Bench Press,1,135,5',
    ].join('\n'), { unit: 'lb' })
    expect(setsOf(parsed)[0].w).toBe(135)
    expect(parsed).toMatchObject({ assumedUnit: true, destinationUnit: 'lb', converted: false })
  })

  it('does not create an exercise for an unsafe unclassifiable duration row', () => {
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Duration Seconds',
      '2026-01-01,Unknown Static Thing,45',
    ].join('\n'), { unit: 'kg' })
    expect(parsed.workouts).toEqual([])
    expect(parsed.customEx).toEqual([])
    expect(parsed.unsafeRows).toBe(1)
    expect(canConfirmImport(parsed, 'kg')).toBe(false)
  })

  it('preserves reps, timed strength and cardio as distinct shapes', () => {
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Category,Weight kg,Reps,Distance km,Duration Seconds,Duration',
      '2026-01-01,Plank,Abs,0,,0,45,',
      '2026-01-02,Walking,Cardio,0,,0,22,',
      '2026-01-03,Bench Press,Chest,60,10,0,,2:00',
    ].join('\n'), { unit: 'kg' })
    expect(setsOf(parsed)).toEqual([
      { mode: 'time', sec: 45, w: 0, done: true },
      { min: 0.4, speed: 0, done: true },
      { w: 60, r: 10, done: true },
    ])
  })

  it('fails closed for invalid destination and unknown distance units', () => {
    expect(parseWorkoutCSV(CSV, { unit: 'stone' })).toEqual({ error: 'invalid-unit' })
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Distance,Distance Unit,Time',
      '2026-01-01,Running,5,furlong,30',
    ].join('\n'), { unit: 'kg' })
    expect(parsed.workouts).toEqual([])
    expect(parsed.unsafeRows).toBe(1)
  })

  it('skips malformed reps and durations instead of changing their measurement shape', () => {
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Weight kg,Reps,Duration Seconds,Duration',
      '2026-01-01,Bench Press,60,not-a-rep,,',
      '2026-01-02,Plank,0,,-5,',
      '2026-01-03,Plank,0,,,not-a-duration',
    ].join('\n'), { unit: 'kg' })
    expect(parsed.workouts).toEqual([])
    expect(parsed.unsafeRows).toBe(3)
  })

  it('rejects duplicate columns that map to the same semantic weight field', () => {
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Weight kg,Weight (kg),Reps',
      '2026-01-01,Bench Press,60,61,5',
    ].join('\n'), { unit: 'kg' })
    expect(parsed).toEqual({ error: 'ambiguous-header' })
  })

  it('rejects structurally malformed CSV with an unclosed quote', () => {
    const parsed = parseWorkoutCSV('Date,Exercise,Weight kg,Reps\n2026-01-01,"Bench Press,60,5', { unit: 'kg' })
    expect(parsed).toEqual({ error: 'malformed' })
  })

  it('rejects a malformed populated duration companion even when seconds are valid', () => {
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Category,Duration Seconds,Duration',
      '2026-01-01,Plank,Abs,60,bogus',
    ].join('\n'), { unit: 'kg' })

    expect(parsed.workouts).toEqual([])
    expect(parsed.unsafeRows).toBe(1)
    expect(parsed.unsafeReasons).toEqual(['Duration must be a finite non-negative number'])
  })

  it('rejects a negative populated duration companion even when seconds are valid', () => {
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Category,Duration Seconds,Duration',
      '2026-01-01,Plank,Abs,60,-1',
    ].join('\n'), { unit: 'kg' })

    expect(parsed.workouts).toEqual([])
    expect(parsed.unsafeRows).toBe(1)
    expect(parsed.unsafeReasons).toEqual(['Duration must be a finite non-negative number'])
  })

  it('keeps seconds precedence when populated duration fields agree', () => {
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Category,Duration Seconds,Duration',
      '2026-01-01,Plank,Abs,60,1',
    ].join('\n'), { unit: 'kg' })

    expect(parsed.unsafeRows).toBe(0)
    expect(setsOf(parsed)).toEqual([{ mode: 'time', sec: 60, w: 0, done: true }])
  })

  it('rejects contradictory populated duration fields', () => {
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Category,Duration Seconds,Duration',
      '2026-01-01,Plank,Abs,60,2',
    ].join('\n'), { unit: 'kg' })

    expect(parsed.workouts).toEqual([])
    expect(parsed.unsafeRows).toBe(1)
    expect(parsed.unsafeReasons).toEqual(['Duration fields contradict each other'])
  })

  it('reports an invalid-date candidate as unsafe and prevents confirmation when all rows are unsafe', () => {
    const parsed = parseWorkoutCSV([
      'Date,Exercise,Weight kg,Reps',
      'not-a-date,Bench Press,60,5',
    ].join('\n'), { unit: 'kg' })

    expect(parsed).toMatchObject({
      workouts: [], skipped: 1, unsafeRows: 1,
      unsafeReasons: ['Date must be recognised'],
    })
    expect(canConfirmImport(parsed, 'kg')).toBe(false)
  })
})

describe('body-weight unit provenance', () => {
  it('converts each CSV row using its own unit', () => {
    const parsed = parseBodyweight([
      'Date,Weight,Weight Unit',
      '2026-01-01,70,kg',
      '2026-01-02,154,lb',
    ].join('\n'), { unit: 'kg' })
    expect(parsed.bodyweight.map(b => b.w)).toEqual([70, 69.9])
    expect(parsed).toMatchObject({ destinationUnit: 'kg', mixedUnits: true, unsafeRows: 0 })
  })

  it('retains same-unit precision and rejects an invalid destination', () => {
    const text = 'Date,Weight kg\n2026-01-01,70.25'
    expect(parseBodyweight(text, { unit: 'kg' }).bodyweight[0].w).toBe(70.25)
    expect(parseBodyweight(text, { unit: 'stone' })).toEqual({ error: 'invalid-unit' })
  })

  it('converts Apple Health per record and reports unknown units', () => {
    const parsed = parseBodyweight([
      '<HealthData>',
      '<Record type="HKQuantityTypeIdentifierBodyMass" unit="kg" value="70" startDate="2026-01-01 08:00:00 +0000"/>',
      '<Record type="HKQuantityTypeIdentifierBodyMass" unit="lb" value="154" startDate="2026-01-02 08:00:00 +0000"/>',
      '<Record type="HKQuantityTypeIdentifierBodyMass" unit="stone" value="11" startDate="2026-01-03 08:00:00 +0000"/>',
      '</HealthData>',
    ].join('\n'), { unit: 'kg' })
    expect(parsed.bodyweight.map(b => b.w)).toEqual([70, 69.9])
    expect(parsed.unsafeRows).toBe(1)
  })

  it('preserves diagnostics when every body-weight row is unsafe', () => {
    const parsed = parseImport([
      'Date,Weight,Weight Unit',
      '2026-01-01,70,stone',
    ].join('\n'), { unit: 'kg' })
    expect(parsed).toMatchObject({
      kind: 'bodyweight', destinationUnit: 'kg', bodyweight: [], unsafeRows: 1,
      unsafeReasons: ['Positive weight has an unknown or blank unit'],
    })
    expect(canConfirmImport(parsed, 'kg')).toBe(false)
  })
})

describe('import idempotence and state boundaries', () => {
  it('merges normalized values once and leaves existing state byte-for-byte unchanged', () => {
    const parsed = parseImport([
      'Date,Exercise,Weight,Weight Unit,Reps',
      '2026-01-02,Bench Press,135,lb,5',
    ].join('\n'), { unit: 'kg' })
    const oldWorkout = { id: 'old', d: '2026-01-01', entries: [{ id: '0025', sets: [{ w: 100, r: 5 }] }] }
    const state = {
      unit: 'kg', bodyweight: [{ d: '2026-01-01', w: 80 }], targetW: 75,
      routines: [{ id: 'r', ex: [{ id: '0025', w: 100 }] }], workouts: [oldWorkout],
      customEx: [], exWeights: { '0025': { w: 100, d: '2026-01-01' } },
    }
    const before = JSON.parse(JSON.stringify(state))
    expect(mergeImport(state, parsed).added).toBe(1)
    expect(mergeImport(state, parsed).added).toBe(0)
    expect(state.workouts[0]).toEqual(before.workouts[0])
    expect(state.bodyweight).toEqual(before.bodyweight)
    expect(state.targetW).toBe(before.targetW)
    expect(state.routines).toEqual(before.routines)
    expect(state.unitsVersion).toBeUndefined()
    expect(state.workouts[1].entries[0].sets[0].w).toBe(61.2)
    expect(state.exWeights['0025']).toEqual({ w: 61.2, d: '2026-01-02' })
  })

  it('rejects confirmation after the profile unit changes', () => {
    const parsed = parseImport('Date,Exercise,Weight kg,Reps\n2026-01-01,Bench Press,60,5', { unit: 'kg' })
    expect(canConfirmImport(parsed, 'kg')).toBe(true)
    expect(canConfirmImport(parsed, 'lb')).toBe(false)

    const state = { unit: 'lb', workouts: [], bodyweight: [], customEx: [], exWeights: {} }
    expect(mergeImport(state, parsed)).toMatchObject({ error: 'stale-unit', added: 0 })
    expect(state.workouts).toEqual([])
  })
})
