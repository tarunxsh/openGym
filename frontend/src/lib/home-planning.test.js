import { describe, expect, it } from 'vitest'
import {
  completedRoutineIdsForDate,
  effectiveRoutineId,
  effectiveRoutineIds,
  effectiveRoutines,
  normalizeDayPlan,
  reconcileStartSessionChoice,
  workoutsForUnit,
} from './history.js'

const routines = [
  { id: 'push', name: 'Push', ex: [] },
  { id: 'pull', name: 'Pull', ex: [] },
  { id: 'legs', name: 'Legs', ex: [] },
]
const base = () => ({
  routines,
  week: { 1: 'push', 2: 'pull' },
  dayPlan: {},
  workouts: [],
  unit: 'kg',
})

describe('Home weekly planning', () => {
  it('normalizes legacy scalar date overrides without changing routine order', () => {
    const state = normalizeDayPlan({ dayPlan: { '2026-08-31': 'push', '2026-09-01': ['pull', 'legs'] } })
    expect(state.dayPlan).toEqual({ '2026-08-31': ['push'], '2026-09-01': ['pull', 'legs'] })
  })

  it('resolves weekly and date-specific multi-routine plans', () => {
    const state = base()
    expect(effectiveRoutineIds(state, '2026-08-31')).toEqual(['push'])
    state.dayPlan['2026-08-31'] = ['legs', 'pull']
    expect(effectiveRoutineIds(state, '2026-08-31')).toEqual(['legs', 'pull'])
    expect(effectiveRoutineIds(state, '2026-08-31').map(id => state.routines.find(r => r.id === id).name)).toEqual(['Legs', 'Pull'])
    expect(effectiveRoutines(state, '2026-08-31').map(r => r.id)).toEqual(['legs', 'pull'])
    expect(effectiveRoutineId(state, '2026-08-31')).toBe('legs')
  })

  it('treats an explicit rest override as empty and ignores unknown ids', () => {
    const state = base()
    state.dayPlan['2026-08-31'] = 'rest'
    expect(effectiveRoutineIds(state, '2026-08-31')).toEqual([])
    state.dayPlan['2026-08-31'] = ['missing', 'pull']
    expect(effectiveRoutineIds(state, '2026-08-31')).toEqual(['pull'])
  })

  it('selects the first unfinished planned session when the chosen one is closed', () => {
    const plans = routines.slice(0, 2)
    expect(reconcileStartSessionChoice(plans, new Set(['push']), 'push')).toBe('pull')
    expect(reconcileStartSessionChoice(plans, new Set(), 'push')).toBe('push')
    expect(reconcileStartSessionChoice(plans, new Set(['push', 'pull']), null)).toBeNull()
  })

  it('marks only routine workouts on the selected date as completed', () => {
    const state = base()
    state.workouts = [
      { d: '2026-08-31', routineId: 'push' },
      { d: '2026-08-31', name: 'Freestyle' },
      { d: '2026-09-01', routineId: 'pull' },
    ]
    expect([...completedRoutineIdsForDate(state, '2026-08-31')]).toEqual(['push'])
  })

  it('filters weekly streak workouts to the active weight unit', () => {
    const state = base()
    state.workouts = [
      { d: '2026-08-31', unit: 'kg' },
      { d: '2026-09-01', unit: 'lb' },
      { d: '2026-09-02' },
    ]
    expect(workoutsForUnit(state)).toEqual([{ d: '2026-08-31', unit: 'kg' }])
  })
})
