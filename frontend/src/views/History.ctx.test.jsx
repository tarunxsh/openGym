// @vitest-environment happy-dom
// The trainer reads a student's History out of the draft in their own memory. assignPlan() sends
// routines and week and nothing else, so anything else written there reaches no one — which is why
// the tab bar drops Start in a context ("a trainer must never be one tap away from logging a
// workout into a student's history"). "Log a past workout" is the same tap by another name, and it
// navigates to /workout, which is not a route in a context at all. It stays out of a context, and
// stays on the trainer's own History.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import History from './History.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'

vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))

let root
let container

function mount() {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter initialEntries={['/history']}><History /></MemoryRouter>))
}

const logButton = () => [...container.querySelectorAll('button')]
  .find(b => b.textContent.includes('Log a past workout'))

beforeEach(() => {
  localStorage.clear()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
  useStore.setState({ S: clone(DEF), user: null, ctx: null, tctx: null })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('History — logging a past workout', () => {
  it('offers it on your own history', () => {
    mount()
    expect(logButton()).toBeTruthy()
  })

  it('hides it while a student is open', () => {
    useStore.setState({ ctx: { id: 'stu-1', name: 'Ana', snap: '', dirty: false } })
    mount()
    expect(logButton()).toBeFalsy()
  })
})
