// @vitest-environment happy-dom
//
// The student context is the one place in the app where the S in memory is not this device's
// profile. Everything that normally happens on a write — the localStorage mirror, the native
// file mirror, the debounced PUT to /api/data — would, in that state, quietly overwrite the
// trainer's own data with their student's. These tests pin the three halves of the deal:
// entering leaves the trainer's stored state alone, editing goes nowhere but memory, and
// leaving restores the trainer from the copy that was never touched.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore, DEF } from './useStore.js'

const api = vi.hoisted(() => vi.fn())

vi.mock('../lib/api.js', () => ({ api }))
vi.mock('../lib/mobile.js', () => ({
  MOBILE: false, nativeLoad: vi.fn(), nativeSave: vi.fn(), syncReminder: vi.fn(),
  // The store calls this once as it is created, and writeAutoBackup on every persist under MOBILE.
  initReminderSync: vi.fn(), writeAutoBackup: vi.fn(),
}))
// The real module pulls in the whole exercise catalogue; the store only calls registerCustom.
vi.mock('../lib/exercises.js', () => ({ registerCustom: vi.fn() }))

const KEY = 'gym_state_v1'

const OWN = {
  unit: 'kg', lang: 'es', theme: 'light', accent: 'sky',
  routines: [{ id: 'own-1', name: 'Trainer own routine', ex: [] }],
  week: { 1: 'own-1' },
  workouts: [{ id: 'w-own', d: '2026-08-01' }],
  _ts: 1000,
}

// Exactly the shape GET /api/trainer/student answers with (api/server.js) — note there is no
// bodyweight key: this student never opted in to sharing it.
const STUDENT = {
  user: { id: 'stu-1', name: 'Ana' },
  unit: 'lb',
  routines: [{ id: 'stu-r1', name: 'Full body', ex: [{ id: '0001', sets: 3, reps: 10 }], assignedBy: 'tr-1' }],
  week: { 3: 'stu-r1' },
  workouts: [{ id: 'w-stu', d: '2026-08-20' }],
  lastSync: 5000,
}

const TRAINER = { id: 'tr-1', name: 'Pepe', trainer: true }
const clone = o => JSON.parse(JSON.stringify(o))
const stored = () => JSON.parse(localStorage.getItem(KEY))

async function enter() {
  api.mockResolvedValueOnce(STUDENT)
  await useStore.getState().enterStudentCtx('stu-1')
  api.mockClear()
}

// The store is a module singleton, so each test rewinds it to "signed-in trainer, own profile
// on this device" rather than re-importing the module.
beforeEach(() => {
  api.mockReset()
  localStorage.clear()
  localStorage.setItem(KEY, JSON.stringify(OWN))
  localStorage.setItem('gym_user', JSON.stringify(TRAINER))
  useStore.setState({ S: Object.assign(clone(DEF), OWN), ctx: null, tctx: null, user: TRAINER })
})
afterEach(() => { vi.useRealTimers(); localStorage.clear() })

describe('student context', () => {
  it('loads the student over DEF without writing a byte of this device’s own state', async () => {
    api.mockResolvedValueOnce(STUDENT)

    await useStore.getState().enterStudentCtx('stu-1')

    expect(api).toHaveBeenCalledWith('/api/trainer/student?id=stu-1')
    const s = useStore.getState()
    expect(s.ctx.id).toBe('stu-1')
    expect(s.ctx.name).toBe('Ana')
    expect(s.ctx.dirty).toBe(false)
    // the baseline "Assign" is judged against — the plan exactly as it was handed over
    expect(typeof s.ctx.snap).toBe('string')
    expect(s.S.routines).toEqual(STUDENT.routines)
    expect(s.S.week).toEqual(STUDENT.week)
    expect(s.S.workouts).toEqual(STUDENT.workouts)
    expect(s.S.unit).toBe('lb')
    // not shared → the key is absent from the response and must not be inherited from anywhere
    expect(s.S.bodyweight).toEqual([])
    // the three preferences App.jsx applies to the document stay the trainer's
    expect(s.S.theme).toBe('light')
    expect(s.S.accent).toBe('sky')
    expect(s.S.lang).toBe('es')
    // and the trainer's own profile is still sitting in localStorage, untouched
    expect(stored()).toEqual(OWN)
  })

  it('marks an edit dirty in memory, and never schedules or sends a push to /api/data', async () => {
    vi.useFakeTimers()
    await enter()

    useStore.getState().update(s => { s.routines[0].name = 'Upper / Lower' })

    expect(useStore.getState().ctx.dirty).toBe(true)
    expect(useStore.getState().S.routines[0].name).toBe('Upper / Lower')
    expect(stored().routines[0].name).toBe('Trainer own routine')

    // the 1500 ms sync debounce that a normal update() arms
    await vi.advanceTimersByTimeAsync(5000)
    expect(api).not.toHaveBeenCalled()

    // and the two explicit paths that would otherwise reach the trainer's own row
    await useStore.getState().pushState()
    await useStore.getState().pullState()
    expect(api).not.toHaveBeenCalled()
    expect(stored()).toEqual(OWN)
  })

  // `dirty` is a comparison against the plan as it was loaded, not a flag any write latches:
  // "Assign" has to be off when there is nothing to assign, and an edit that was typed and then
  // taken back is nothing to assign.
  it('turns dirty off again when an edit is undone, and ignores writes outside routines/week', async () => {
    await enter()

    useStore.getState().update(s => { s.routines[0].name = 'Upper / Lower' })
    expect(useStore.getState().ctx.dirty).toBe(true)

    useStore.getState().update(s => { s.routines[0].name = 'Full body' })
    expect(useStore.getState().ctx.dirty).toBe(false)

    // added then removed again — key order is not a change either
    useStore.getState().update(s => { s.week[5] = 'stu-r1' })
    expect(useStore.getState().ctx.dirty).toBe(true)
    useStore.getState().update(s => { delete s.week[5] })
    expect(useStore.getState().ctx.dirty).toBe(false)

    // assignPlan() sends routines + week and nothing else, so nothing else may enable it
    useStore.getState().update(s => { s.unit = 'kg'; s.bodyweight = [{ d: '2026-08-24', w: 61 }] })
    expect(useStore.getState().ctx.dirty).toBe(false)
  })

  it('sends the plan only through assignPlan, which clears dirty on success and keeps it on failure', async () => {
    await enter()
    useStore.getState().update(s => { s.week[5] = 'stu-r1' })
    expect(useStore.getState().ctx.dirty).toBe(true)

    const rejected = new Error('a routine needs 3 to 12 exercises')
    rejected.status = 400
    api.mockRejectedValueOnce(rejected)
    await expect(useStore.getState().assignPlan()).rejects.toThrow('a routine needs 3 to 12 exercises')
    expect(useStore.getState().ctx.dirty).toBe(true)

    api.mockResolvedValueOnce({ ok: true, routines: 1, ts: 7 })
    await useStore.getState().assignPlan()

    const [path, opts] = api.mock.calls.at(-1)
    expect(path).toBe('/api/trainer/student/plan')
    expect(opts.method).toBe('PUT')
    expect(JSON.parse(opts.body)).toEqual({
      id: 'stu-1',
      routines: STUDENT.routines,
      week: { 3: 'stu-r1', 5: 'stu-r1' },
    })
    expect(useStore.getState().ctx.dirty).toBe(false)
  })

  it('restores the trainer’s own state on the way out, edits and all discarded', async () => {
    await enter()
    useStore.getState().update(s => { s.routines[0].name = 'edited but never assigned' })

    useStore.getState().exitStudentCtx()

    const s = useStore.getState()
    expect(s.ctx).toBe(null)
    expect(s.S.routines).toEqual(OWN.routines)
    expect(s.S.workouts).toEqual(OWN.workouts)
    expect(s.S.unit).toBe('kg')
    expect(s.S.theme).toBe('light')
  })
})

// The same deal from the other side: two things a trainer keeps for THEMSELVES that
// are written while somebody else's data is the S in memory. A template is saved from a student's
// Plan screen but belongs to the trainer, so it has to reach the trainer's own profile without
// going through persist()/pushState() — which would put the student's draft there instead. A note
// is the mirror image: it is about a student, and must never leave the trainer's own state.
describe('trainer templates and private notes', () => {
  const TPL = {
    id: 't1', name: 'Beginner 3-day', created: 1700000000000,
    routines: [{ id: 'r-t', name: 'Full body A', emoji: 'figureStrength', ex: [{ id: '0001', sets: 3, reps: 10 }] }],
    week: { 1: 'r-t' },
  }
  const withTemplates = list => localStorage.setItem(KEY, JSON.stringify({ ...OWN, ptTemplates: list }))

  it('saves the plan on screen into the trainer’s stored profile, leaving the draft untouched', async () => {
    await enter()
    useStore.getState().update(s => { s.week[5] = 'stu-r1' })   // an edit not yet assigned counts too
    const draft = useStore.getState().S

    const tpl = useStore.getState().saveTemplate('  Beginner 3-day  ')

    expect(tpl.name).toBe('Beginner 3-day')
    expect(tpl.kind).toBe('plan')                 // every saved plan is stamped now
    // the routine's exercises survive, but assignedBy does not — a template is not an assignment,
    // so it must not show a "PT" badge on apply before it has actually been assigned to anyone
    expect(tpl.routines).toEqual(STUDENT.routines.map(({ assignedBy, ...r }) => r))
    expect(tpl.routines[0]).not.toHaveProperty('assignedBy')
    expect(tpl.week).toEqual({ 3: 'stu-r1', 5: 'stu-r1' })
    // nothing about the student context moved: same S object, same unassigned edit
    expect(useStore.getState().S).toBe(draft)
    expect(useStore.getState().ctx.dirty).toBe(true)
    // the write landed on the trainer's own profile in localStorage, stamped fresh
    const own = stored()
    expect(own.ptTemplates).toEqual([tpl])
    expect(own.routines).toEqual(OWN.routines)
    expect(own.workouts).toEqual(OWN.workouts)
    expect(own._ts).toBeGreaterThan(OWN._ts)
    // and it is a copy — editing the draft afterwards must not rewrite the template
    useStore.getState().update(s => { s.routines[0].name = 'Renamed after saving' })
    expect(stored().ptTemplates[0].routines[0].name).toBe('Full body')
    // synced as the trainer's own state, never through the student's plan endpoint
    const [path, opts] = api.mock.calls.at(-1)
    expect(path).toBe('/api/data')
    expect(opts.method).toBe('PUT')
    expect(JSON.parse(opts.body).state.ptTemplates).toEqual([tpl])
  })

  it('drops empty routines when saving a template, and saves nothing when none survive', async () => {
    await enter()
    // a draft with one real routine and one the trainer left empty
    useStore.getState().update(s => {
      s.routines = [
        { id: 'good', name: 'Legs', ex: [{ id: '0002', sets: 4, reps: 8 }] },
        { id: 'empty', name: 'WIP', ex: [] }
      ]
      s.week = { 1: 'good', 2: 'empty' }
    })
    const tpl = useStore.getState().saveTemplate('Mixed')
    // the empty routine — which the server would reject on assign — never enters the template,
    // and the week day that pointed at it is pruned with it
    expect(tpl.routines.map(r => r.id)).toEqual(['good'])
    expect(tpl.week).toEqual({ 1: 'good' })

    // a draft whose routines are all empty has nothing worth keeping: no template, nothing stored
    const before = stored().ptTemplates.length
    useStore.getState().update(s => { s.routines = [{ id: 'x', name: 'x', ex: [] }]; s.week = {} })
    expect(useStore.getState().saveTemplate('Empty')).toBe(null)
    expect(stored().ptTemplates).toHaveLength(before)
  })

  it('leaves gym_dirty behind when the in-context sync fails', async () => {
    await enter()
    api.mockRejectedValueOnce(new Error('offline'))

    useStore.getState().saveTemplate('Offline one')

    expect(stored().ptTemplates).toHaveLength(1)          // stored locally either way
    await vi.waitFor(() => expect(localStorage.getItem('gym_dirty')).toBe('1'))
  })

  // A template no longer needs a student open. On the trainer's own Plan screen (no ctx)
  // both save methods take get().S — which is now the trainer's own profile — and write it back
  // through the ordinary update() path, not saveOwn. So a trainer can build their template
  // library straight from their own routines.
  it('saves a template from the trainer’s own plan outside any context', async () => {
    // sign the trainer in on a profile that actually has a routine with exercises
    const ownPlan = {
      ...OWN,
      routines: [{ id: 'o1', name: 'Chest', ex: [{ id: '0025', sets: 4, reps: 8 }] }],
      week: { 1: 'o1' },
    }
    localStorage.setItem(KEY, JSON.stringify(ownPlan))
    useStore.setState({ S: Object.assign(clone(DEF), ownPlan), ctx: null, user: TRAINER })

    const plan = useStore.getState().saveTemplate('My split')
    expect(plan.kind).toBe('plan')
    const block = useStore.getState().saveRoutineTemplate('o1', 'Chest block')
    expect(block.kind).toBe('routine')
    expect(block.routine).toEqual({ name: 'Chest', ex: [{ id: '0025', sets: 4, reps: 8 }] })

    // both landed on the trainer's own profile through the normal write path
    expect(stored().ptTemplates.map(t => t.kind)).toEqual(['plan', 'routine'])
    // an empty own plan has nothing to save
    useStore.getState().update(s => { s.routines = [{ id: 'e', name: 'x', ex: [] }] })
    expect(useStore.getState().saveTemplate('Nope')).toBe(null)
    expect(useStore.getState().saveRoutineTemplate('e', 'Nope')).toBe(null)
  })

  it('applies a plan template (legacy, no kind) onto the student’s draft and lights up Assign', async () => {
    withTemplates([TPL])                          // TPL has no `kind` — the legacy shape, treated as a plan
    await enter()
    expect(useStore.getState().ctx.dirty).toBe(false)

    expect(useStore.getState().applyTemplate('t1')).toEqual({ kind: 'plan', routineId: null })

    const s = useStore.getState()
    expect(s.S.routines).toEqual(TPL.routines)
    expect(s.S.week).toEqual(TPL.week)
    expect(s.S.workouts).toEqual(STUDENT.workouts)   // the plan, and only the plan
    expect(s.ctx.dirty).toBe(true)
    // the draft gets a copy: editing it must not rewrite the template it came from
    useStore.getState().update(x => { x.routines[0].name = 'Edited on the student' })
    expect(stored().ptTemplates).toEqual([TPL])
    // an id that is not there changes nothing at all
    expect(useStore.getState().applyTemplate('gone')).toBe(false)
    expect(useStore.getState().S.routines[0].name).toBe('Edited on the student')
  })

  // The second, finer kind of template — a single routine kept as a reusable block.
  it('saves one routine as a routine-kind template, stripped of its id and assignedBy', async () => {
    await enter()

    const tpl = useStore.getState().saveRoutineTemplate('stu-r1', '  Full body block  ')

    expect(tpl.kind).toBe('routine')
    expect(tpl.name).toBe('Full body block')
    // the routine travels as a template: its config, but never the id it had on the student nor
    // the assignedBy the server stamped — those are minted fresh at the far end
    expect(tpl.routine).toEqual({ name: 'Full body', ex: [{ id: '0001', sets: 3, reps: 10 }] })
    expect(tpl.routine.id).toBeUndefined()
    expect(tpl.routine.assignedBy).toBeUndefined()
    // landed on the trainer's own profile, the student draft untouched and not marked dirty
    expect(stored().ptTemplates).toEqual([tpl])
    expect(useStore.getState().ctx.dirty).toBe(false)
    // and it is a copy — editing the student's routine afterwards must not rewrite the template
    useStore.getState().update(s => { s.routines[0].ex[0].reps = 99 })
    expect(stored().ptTemplates[0].routine.ex[0].reps).toBe(10)
    // synced as the trainer's own state, never through the student's plan endpoint
    const [path, opts] = api.mock.calls.at(-1)
    expect(path).toBe('/api/data')
    expect(JSON.parse(opts.body).state.ptTemplates[0].kind).toBe('routine')
  })

  it('refuses to save a routine template for a missing or empty routine', async () => {
    await enter()
    expect(useStore.getState().saveRoutineTemplate('nope', 'X')).toBe(null)   // no such routine
    useStore.getState().update(s => { s.routines.push({ id: 'empty', name: 'WIP', ex: [] }) })
    expect(useStore.getState().saveRoutineTemplate('empty', 'X')).toBe(null)  // no exercises
    expect(stored().ptTemplates || []).toEqual([])                            // nothing stored either way
  })

  // A routine kept as a template must carry its deload flag (excludeFromProgression) like it does
  // its prog policy, or a deload block silently becomes a normal progressing routine on apply.
  it('keeps the deload exclusion flag on a routine template, and only when it is set', async () => {
    await enter()
    const plain = useStore.getState().saveRoutineTemplate('stu-r1', 'Plain block')
    expect('excludeFromProgression' in plain.routine).toBe(false)             // no stray key when unset
    useStore.getState().update(s => { s.routines.find(r => r.id === 'stu-r1').excludeFromProgression = true })
    const deload = useStore.getState().saveRoutineTemplate('stu-r1', 'Deload block')
    expect(deload.routine.excludeFromProgression).toBe(true)                  // flag rides into the block
  })

  it('applies a routine template additively — one new routine, fresh id, week and rest untouched', async () => {
    const RT = {
      id: 'rt1', name: 'Arm block', created: 1700000000000, kind: 'routine',
      routine: { name: 'Arms', emoji: 'arm', ex: [{ id: '0009', sets: 3, reps: 12 }] }
    }
    withTemplates([RT])
    await enter()
    expect(useStore.getState().ctx.dirty).toBe(false)

    const res = useStore.getState().applyTemplate('rt1')
    expect(res.kind).toBe('routine')
    expect(typeof res.routineId).toBe('string')

    const s = useStore.getState()
    // the student's existing routine and their week are left exactly as they were
    expect(s.S.routines).toHaveLength(2)
    expect(s.S.routines[0]).toEqual(STUDENT.routines[0])
    expect(s.S.week).toEqual(STUDENT.week)
    // the added routine carries a fresh id (not the template's), no assignedBy, and its config
    const added = s.S.routines[1]
    expect(added.id).toBe(res.routineId)
    expect(added.id).not.toBe('rt1')
    expect(added.assignedBy).toBeUndefined()
    expect(added.name).toBe('Arms')
    expect(added.ex).toEqual([{ id: '0009', sets: 3, reps: 12 }])
    // additive still means unassigned — the banner's Assign lights up
    expect(s.ctx.dirty).toBe(true)
    // a copy: editing the added routine must not rewrite the template it came from
    useStore.getState().update(x => { x.routines[1].name = 'Edited' })
    expect(stored().ptTemplates[0].routine.name).toBe('Arms')
  })

  // The composed flow the DayAssign sheet runs — apply a routine template, then point a
  // week day at the routine it just minted. One tap for the trainer: the block is added AND lands
  // on the chosen day, without touching the student's other routines or their other days. (The
  // sheet UI that wires this together is not covered by a unit test.)
  it('adds a routine template to a specific day: routine minted, that day set, everything else intact', async () => {
    const RT = {
      id: 'rt2', name: 'Legs block', created: 1700000000000, kind: 'routine',
      routine: { name: 'Legs', emoji: 'legs', ex: [{ id: '0002', sets: 4, reps: 8 }] }
    }
    withTemplates([RT])
    await enter()

    const res = useStore.getState().applyTemplate('rt2')
    expect(typeof res.routineId).toBe('string')
    // place it on Tuesday (day index 2), which the student had free
    useStore.getState().update(s => { s.week[2] = res.routineId })

    const s = useStore.getState()
    // the added routine is a second entry with a fresh id and the template's config
    expect(s.S.routines).toHaveLength(2)
    expect(s.S.routines[0]).toEqual(STUDENT.routines[0])   // the pre-existing routine is untouched
    expect(s.S.routines[1].id).toBe(res.routineId)
    expect(s.S.routines[1].name).toBe('Legs')
    expect(s.S.routines[1].ex).toEqual([{ id: '0002', sets: 4, reps: 8 }])
    // the chosen day now points at the new routine, and the student's own day (3) is left as it was
    expect(s.S.week[2]).toBe(res.routineId)
    expect(s.S.week[3]).toBe('stu-r1')
    // nothing has reached the student yet — the banner's Assign is what sends it
    expect(s.ctx.dirty).toBe(true)
  })

  it('deletes a template with an ordinary write outside a context, and never inside one', async () => {
    vi.useFakeTimers()
    const other = { ...TPL, id: 't2', name: 'Upper / Lower' }
    useStore.setState({ S: Object.assign(clone(DEF), OWN, { ptTemplates: [TPL, other] }) })

    useStore.getState().deleteTemplate('t1')

    expect(useStore.getState().S.ptTemplates).toEqual([other])
    expect(stored().ptTemplates).toEqual([other])
    await vi.advanceTimersByTimeAsync(2000)             // the ordinary 1500 ms sync debounce
    const [path, opts] = api.mock.calls.at(-1)
    expect(path).toBe('/api/data')
    expect(JSON.parse(opts.body).state.ptTemplates).toEqual([other])

    // inside a context the S on screen is the student's, so this write is refused outright
    await enter()
    useStore.getState().deleteTemplate('t2')
    expect(stored().ptTemplates).toEqual([other])
  })

  it('keeps a private note in the trainer’s own state, out of everything sent to the student', async () => {
    vi.useFakeTimers()
    useStore.getState().setStudentNote('stu-1', '  Left shoulder — no overhead press  ')
    expect(useStore.getState().S.ptNotes).toEqual({ 'stu-1': 'Left shoulder — no overhead press' })
    expect(stored().ptNotes).toEqual({ 'stu-1': 'Left shoulder — no overhead press' })

    // emptying the box deletes the note rather than storing an empty string
    useStore.getState().setStudentNote('stu-1', '   ')
    expect(stored().ptNotes).toEqual({})

    useStore.getState().setStudentNote('stu-1', 'Knee rehab until October')
    await enter()
    useStore.getState().update(s => { s.week[5] = 'stu-r1' })
    api.mockResolvedValueOnce({ ok: true, routines: 1 })
    await useStore.getState().assignPlan()

    const body = JSON.parse(api.mock.calls.at(-1)[1].body)
    expect(Object.keys(body).sort()).toEqual(['id', 'routines', 'week'])
    expect(JSON.stringify(body)).not.toContain('Knee rehab')
    // and in a context the note cannot be written at all — S is the student's
    useStore.getState().setStudentNote('stu-1', 'written from inside a context')
    expect(stored().ptNotes).toEqual({ 'stu-1': 'Knee rehab until October' })
  })
})

// The template-edit context (tctx) — the twin of the student context, for BUILDING a
// library template from scratch through the ordinary Plan / RoutineEdit editors. Same three-part
// deal as the student context, pinned here: entering leaves the trainer's stored profile
// untouched (the scratch is memory-only), editing goes nowhere but memory, and the only thing that
// leaves is saveTemplateEdit(), which writes the trainer's own ptTemplates directly.
describe('template-edit context', () => {
  const withTemplates = list => {
    localStorage.setItem(KEY, JSON.stringify({ ...OWN, ptTemplates: list }))
    useStore.setState({ S: Object.assign(clone(DEF), OWN, { ptTemplates: list }), ctx: null, tctx: null, user: TRAINER })
  }

  it('opens a scratch routine over DEF, keeping the trainer’s prefs and their stored state untouched', () => {
    const rid = useStore.getState().enterTemplateEdit({ kind: 'routine', id: null })

    const s = useStore.getState()
    expect(typeof rid).toBe('string')
    expect(s.tctx.kind).toBe('routine')
    expect(s.tctx.id).toBe(null)
    expect(s.tctx.dirty).toBe(false)
    expect(typeof s.tctx.snap).toBe('string')
    // A routine tctx carries the scratch routine id so App.jsx can render RoutineEdit
    // directly, off the router
    expect(s.tctx.routineId).toBe(rid)
    // exactly one empty routine, freshly minted — not the trainer's own 'own-1'
    expect(s.S.routines).toHaveLength(1)
    expect(s.S.routines[0].id).toBe(rid)
    expect(s.S.routines[0].id).not.toBe('own-1')
    expect(s.S.routines[0].ex).toEqual([])
    expect(s.S.routines[0].name).toBe('New routine')
    expect(s.S.week).toEqual({})
    // the three preferences App.jsx applies to the document stay the trainer's
    expect(s.S.theme).toBe('light')
    expect(s.S.accent).toBe('sky')
    expect(s.S.lang).toBe('es')
    // and the trainer's own profile is still sitting in localStorage, untouched
    expect(stored()).toEqual(OWN)
  })

  it('opens a plan scratch empty, and pre-loads an existing template when editing one', () => {
    // new plan: nothing on the scratch
    useStore.getState().enterTemplateEdit({ kind: 'plan', id: null })
    expect(useStore.getState().S.routines).toEqual([])
    expect(useStore.getState().S.week).toEqual({})
    expect(useStore.getState().enterTemplateEdit).toBeTypeOf('function')

    // editing an existing plan template: its routines (with their ids) and week are on the scratch
    const tpl = {
      id: 'tpl-p', name: 'Old split', created: 111, kind: 'plan',
      routines: [{ id: 'r-a', name: 'A', ex: [{ id: '0001', sets: 3, reps: 10 }] }],
      week: { 1: 'r-a' },
    }
    withTemplates([tpl])
    const rid = useStore.getState().enterTemplateEdit({ kind: 'plan', id: 'tpl-p' })
    expect(rid).toBe(null)
    const s = useStore.getState()
    expect(s.tctx.id).toBe('tpl-p')
    expect(s.tctx.routineId).toBe(null)   // a plan tctx carries no routine id
    expect(s.S.routines).toEqual(tpl.routines)
    expect(s.S.week).toEqual(tpl.week)
    // a copy — editing the scratch must not rewrite the stored template
    useStore.getState().update(x => { x.routines[0].name = 'Edited' })
    expect(stored().ptTemplates[0].routines[0].name).toBe('A')
  })

  it('marks edits dirty in memory, and writes neither localStorage nor /api/data', async () => {
    vi.useFakeTimers()
    useStore.getState().enterTemplateEdit({ kind: 'routine', id: null })
    expect(useStore.getState().tctx.dirty).toBe(false)

    useStore.getState().update(s => { s.routines[0].ex.push({ id: '0001', sets: 3, reps: 10 }) })
    expect(useStore.getState().tctx.dirty).toBe(true)
    expect(stored()).toEqual(OWN)   // the trainer's own profile is untouched

    // the 1500 ms sync debounce a normal update() arms must not fire here
    await vi.advanceTimersByTimeAsync(5000)
    expect(api).not.toHaveBeenCalled()

    // and the two explicit sync paths early-return in a tctx
    await useStore.getState().pushState()
    await useStore.getState().pullState()
    expect(api).not.toHaveBeenCalled()
    expect(stored()).toEqual(OWN)

    // dirty is a snapshot compare, not a latch: undo the edit and it turns back off
    useStore.getState().update(s => { s.routines[0].ex.pop() })
    expect(useStore.getState().tctx.dirty).toBe(false)
  })

  it('saves a routine-kind template to the trainer’s own profile, no id/assignedBy on the routine', () => {
    useStore.getState().enterTemplateEdit({ kind: 'routine', id: null })
    useStore.getState().update(s => {
      s.routines[0].name = 'Arms'
      s.routines[0].emoji = 'arm'
      s.routines[0].ex.push({ id: '0009', sets: 3, reps: 12 })
    })

    const item = useStore.getState().saveTemplateEdit('  My arms  ')

    expect(item.kind).toBe('routine')
    expect(item.name).toBe('My arms')
    expect(typeof item.id).toBe('string')
    expect(typeof item.created).toBe('number')
    // the routine travels as config only — no id, no assignedBy
    expect(item.routine).toEqual({ name: 'Arms', emoji: 'arm', ex: [{ id: '0009', sets: 3, reps: 12 }] })
    expect(item.routine.id).toBeUndefined()
    expect(item.routine.assignedBy).toBeUndefined()
    // landed on the trainer's own profile in localStorage, their own routines intact
    expect(stored().ptTemplates).toEqual([item])
    expect(stored().routines).toEqual(OWN.routines)
    // synced as the trainer's own state, through /api/data — never a plan endpoint
    const [path, opts] = api.mock.calls.at(-1)
    expect(path).toBe('/api/data')
    expect(opts.method).toBe('PUT')
    expect(JSON.parse(opts.body).state.ptTemplates[0].kind).toBe('routine')
  })

  it('saves a plan-kind template with empty routines dropped and the week pruned', () => {
    useStore.getState().enterTemplateEdit({ kind: 'plan', id: null })
    useStore.getState().update(s => {
      s.routines = [
        { id: 'p1', name: 'Push', ex: [{ id: '0001', sets: 3, reps: 10 }], assignedBy: 'x' },
        { id: 'p2', name: 'WIP', ex: [] },
      ]
      s.week = { 1: 'p1', 2: 'p2' }
    })

    const item = useStore.getState().saveTemplateEdit('Split')

    expect(item.kind).toBe('plan')
    expect(item.routines.map(r => r.id)).toEqual(['p1'])         // the empty routine is dropped
    expect(item.routines[0]).not.toHaveProperty('assignedBy')    // and assignedBy stripped
    expect(item.week).toEqual({ 1: 'p1' })                       // the week pruned to survivors
    expect(stored().ptTemplates).toEqual([item])
  })

  it('preserves id and created when editing an existing template', () => {
    const existing = {
      id: 'tpl-r', name: 'Old', created: 111, kind: 'routine',
      routine: { name: 'Legs', emoji: 'legs', ex: [{ id: '0002', sets: 4, reps: 8 }] },
    }
    withTemplates([existing])

    const rid = useStore.getState().enterTemplateEdit({ kind: 'routine', id: 'tpl-r' })
    // the scratch carries the template's routine under a fresh routine id
    expect(useStore.getState().S.routines[0].id).toBe(rid)
    expect(useStore.getState().S.routines[0].name).toBe('Legs')
    expect(useStore.getState().S.routines[0].ex).toEqual([{ id: '0002', sets: 4, reps: 8 }])

    useStore.getState().update(s => { s.routines[0].name = 'Legs v2' })
    const item = useStore.getState().saveTemplateEdit('Renamed')

    expect(item.id).toBe('tpl-r')          // same id, replaced in place
    expect(item.created).toBe(111)         // created preserved
    expect(item.name).toBe('Renamed')
    expect(item.routine.name).toBe('Legs v2')
    expect(stored().ptTemplates).toHaveLength(1)
    expect(stored().ptTemplates[0].id).toBe('tpl-r')
  })

  it('saves nothing for an empty routine or an all-empty plan', () => {
    useStore.getState().enterTemplateEdit({ kind: 'routine', id: null })
    expect(useStore.getState().saveTemplateEdit('x')).toBe(null)     // routine has no exercises
    expect(stored().ptTemplates || []).toEqual([])

    useStore.getState().enterTemplateEdit({ kind: 'plan', id: null })
    useStore.getState().update(s => { s.routines = [{ id: 'e', name: 'x', ex: [] }]; s.week = {} })
    expect(useStore.getState().saveTemplateEdit('y')).toBe(null)     // no routine survives
    expect(stored().ptTemplates || []).toEqual([])
  })

  it('restores the trainer’s own state on exit, discarding the scratch', () => {
    useStore.getState().enterTemplateEdit({ kind: 'plan', id: null })
    useStore.getState().update(s => { s.routines = [{ id: 'z', name: 'Z', ex: [{ id: '0001', sets: 3, reps: 10 }] }] })

    useStore.getState().exitTemplateEdit()

    const s = useStore.getState()
    expect(s.tctx).toBe(null)
    expect(s.S.routines).toEqual(OWN.routines)
    expect(s.S.week).toEqual(OWN.week)
    expect(s.S.workouts).toEqual(OWN.workouts)
    expect(s.S.unit).toBe('kg')
  })

  it('is refused while a student context is open — the two are mutually exclusive', async () => {
    await enter()   // opens a student context
    const before = useStore.getState().S

    const r = useStore.getState().enterTemplateEdit({ kind: 'routine', id: null })

    expect(r).toBe(null)
    expect(useStore.getState().tctx).toBe(null)
    expect(useStore.getState().ctx).not.toBe(null)
    expect(useStore.getState().S).toBe(before)   // the student's draft is untouched
  })
})
