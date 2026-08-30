// @vitest-environment happy-dom
// A routine-kind template renders RoutineEdit directly, off the router (App.jsx passes
// templateRoutineId). In that mode the TemplateBanner is the only way out, so RoutineEdit must not
// offer its own /plan exits (the back button and the Delete-routine button) — there is no /plan
// route in that context to navigate to. The routed editor keeps both.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RoutineEdit from './RoutineEdit.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'

vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))

let root
let container

function withRoutine() {
  const S = clone(DEF)
  S.routines = [{ id: 'rt1', name: 'Arm block', emoji: '', ex: [] }]
  useStore.setState({ S, user: null, tctx: null })
}

function mount(el) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(el))
}

const byText = txt => [...container.querySelectorAll('button')].find(b => b.textContent.includes(txt))
const byLabel = lbl => container.querySelector(`button[aria-label="${lbl}"]`)

beforeEach(() => {
  localStorage.clear()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
  useStore.setState({ S: clone(DEF), user: null, tctx: null })
  root = null
  container = null
})

afterEach(() => {
  if (root) act(() => root.unmount())
  if (container) container.remove()
})

describe('RoutineEdit in a routine-kind template (direct render)', () => {
  it('renders the scratch routine and hides the back + delete exits', () => {
    withRoutine()
    mount(<MemoryRouter initialEntries={['/trainer']}><RoutineEdit templateRoutineId="rt1" /></MemoryRouter>)

    // the editor is on screen: the routine name field carries the scratch name
    expect(container.querySelector('input.input')?.value).toBe('Arm block')
    // no /plan exits — the TemplateBanner (rendered by the Shell, not here) owns navigation
    expect(byLabel('Plan')).toBeFalsy()
    expect(byText('Delete routine')).toBeFalsy()
  })
})

describe('RoutineEdit on the router (unchanged)', () => {
  it('keeps the back button and the delete control when opened via /plan/r/:id', () => {
    withRoutine()
    mount(
      <MemoryRouter initialEntries={['/plan/r/rt1']}>
        <Routes><Route path="/plan/r/:id" element={<RoutineEdit />} /></Routes>
      </MemoryRouter>
    )

    expect(container.querySelector('input.input')?.value).toBe('Arm block')
    expect(byLabel('Plan')).toBeTruthy()
    expect(byText('Delete routine')).toBeTruthy()
  })
})
