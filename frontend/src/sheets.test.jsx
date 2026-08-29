// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { importFromApp } from './sheets.jsx'
import { useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'

const mounted = []
const BrowserFileReader = globalThis.FileReader

class TextFileReader {
  readAsText(file) {
    this.result = file.text
    this.onload()
  }
}

function openImport(text) {
  act(() => importFromApp({ text }))
  const sheet = useUI.getState().sheets.at(-1)
  expect(sheet).toBeDefined()
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  return host
}

describe('import preview safety diagnostics', () => {
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    globalThis.FileReader = TextFileReader
    useUI.setState({ sheets: [], toastMsg: '' })
    useStore.setState(s => ({
      S: { ...s.S, unit: 'kg', workouts: [], bodyweight: [], customEx: [], exWeights: {} },
    }))
    document.body.innerHTML = ''
  })

  afterEach(() => {
    act(() => { mounted.splice(0).forEach(root => root.unmount()) })
    globalThis.FileReader = BrowserFileReader
  })

  it('shows representative reasons and disables confirmation for an all-unsafe workout file', () => {
    const host = openImport([
      'Date,Exercise,Weight,Weight Unit,Reps',
      '2026-01-01,Bench Press,60,stone,5',
    ].join('\n'))

    expect(host.textContent).toContain('Positive weight has an unknown or blank unit')
    expect([...host.querySelectorAll('button')].find(button => /nothing new/i.test(button.textContent)).disabled).toBe(true)
  })

  it('previews an invalid-date candidate as unsafe and disables confirmation', () => {
    const host = openImport([
      'Date,Exercise,Weight kg,Reps',
      'not-a-date,Bench Press,60,5',
    ].join('\n'))

    expect(host.textContent).toContain('Date must be recognised')
    expect([...host.querySelectorAll('button')].find(button => /nothing new/i.test(button.textContent)).disabled).toBe(true)
  })

  it('shows representative reasons and disables confirmation for an all-unsafe body-weight file', () => {
    const host = openImport([
      'Date,Weight,Weight Unit',
      '2026-01-01,70,stone',
    ].join('\n'))

    expect(host.textContent).toContain('Positive weight has an unknown or blank unit')
    expect([...host.querySelectorAll('button')].find(button => /nothing new/i.test(button.textContent)).disabled).toBe(true)
  })

  it('explains that a stale unit preview must be selected and parsed again', () => {
    const text = 'Date,Exercise,Weight kg,Reps\n2026-01-01,Bench Press,60,5'
    act(() => importFromApp({ text }))
    useStore.setState(s => ({ S: { ...s.S, unit: 'lb' } }))
    const sheet = useUI.getState().sheets.at(-1)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    mounted.push(root)
    act(() => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))

    expect(host.textContent).toContain('profile unit changed from kg to lb')
    expect(host.textContent).toContain('Select the file again')
    expect([...host.querySelectorAll('button')].find(button => /nothing new/i.test(button.textContent))).toBeUndefined()
  })
})
