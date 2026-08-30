// @vitest-environment happy-dom

import { beforeEach, describe, expect, it } from 'vitest'
import { finishWorkout } from './sheets.jsx'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'

const clone = value => JSON.parse(JSON.stringify(value))
const set = (w, r) => ({ w, r, done: true })
const entry = (id, w, r) => ({ id, sets: [set(w, r)] })

function finishSummaryRecords() {
  finishWorkout()
  const summary = useUI.getState().sheets.at(-1)
  return summary.render(() => {}).props.e1prs
}

beforeEach(() => {
  localStorage.clear()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
  useStore.setState({ S: clone(DEF), user: null })
})

describe('finish summary estimated-1RM aggregation', () => {
  it('omits records for active entries without an exact exercise identity', () => {
    const S = clone(DEF)
    S.sound = false
    S.workouts = [{
      d: '2026-01-01', start: 1,
      entries: [entry(null, 100, 1), entry('', 100, 1)],
    }]
    S.active = {
      id: 'active', d: '2026-01-02', start: 2, name: 'Invalid identities',
      entries: [entry(null, 90, 5), entry('', 90, 5)],
    }
    useStore.setState({ S })

    expect(finishSummaryRecords()).toEqual([])
  })

  it('emits one record for duplicate occurrences of the same exact exercise ID', () => {
    const S = clone(DEF)
    S.sound = false
    S.workouts = [{ d: '2026-01-01', start: 1, entries: [entry('bench', 100, 1)] }]
    S.active = {
      id: 'active', d: '2026-01-02', start: 2, name: 'Duplicate bench',
      entries: [entry('bench', 80, 5), entry('bench', 90, 5)],
    }
    useStore.setState({ S })

    expect(finishSummaryRecords()).toEqual([
      { id: 'bench', est: 105, w: 90, r: 5, prev: 100 },
    ])
  })
})
