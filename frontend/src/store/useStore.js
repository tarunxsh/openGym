import { create } from 'zustand'
import { api, setRemoteAuth } from '../lib/api.js'
import { localTZ, uid } from '../lib/format.js'
import { registerCustom } from '../lib/exercises.js'
import { DEMO, DEMO_SEEDED } from '../lib/demo.js'
import { guestAllowed } from '../lib/guest.js'
import { MOBILE, initReminderSync, nativeLoad, nativeSave, syncReminder, writeAutoBackup } from '../lib/mobile.js'
import { loadRemote, chooseLocal, forgetRemote, connect } from '../lib/remote.js'
import { t } from '../lib/i18n-core.js'
import { DEFAULT_GLYPH } from '../lib/glyphs.js'

const KEY = 'gym_state_v1'
export const DEF = {
  unit: 'kg', restSec: 90, restPauseSec: 15, sound: true, timerFlash: false, keepAwake: true, lang: 'en',
  theme: 'dark', accent: 'lime', body: 'male', targetW: null,
  bodyweight: [], routines: [], week: {}, dayPlan: {},
  exWeights: {}, workouts: [], active: null, customEx: [], gifSize: 'full',
  // effort: which per-set effort scale is logged — 'none' | 'rir' | 'rpe'. null, not 'none', so
  // that a profile which never chose (loaded state is overlaid on DEF, on every path: local,
  // server pull, backup import) still falls back to the `showRir` boolean this replaced and
  // keeps the column it had. See effortOf.
  reminder: { on: false, time: '08:00', tz: null }, effort: null, autoBackup: false,
  // Equipment profiles (issue: filter Library/picker/routines by what you actually own —
  // e.g. "Home" vs "Gym" — building on the session-only equipment filter from issue #6).
  equipProfiles: [], activeEquipId: null, equipFilterOn: false,
  // Standing per-exercise notes, keyed by exercise id: the gym-specific facts that are true
  // every time you do the movement ("seat 4, pin 7"). Distinct from a routine's `note`, which
  // belongs to one exercise in one plan, and from a session note, which belongs to one day.
  exNotes: {},
  // Personal trainer, trainer side only — both live in the TRAINER's own state and are never
  // sent anywhere but /api/data (assignPlan carries routines + week and nothing else):
  //  · ptTemplates: reusable building blocks, discriminated by `kind`:
  //      - plan    { id, name, created, kind:'plan', routines, week } — a whole weekly plan
  //      - routine { id, name, created, kind:'routine', routine:{ name, emoji, ex, prog? } } — one block
  //    A legacy item with no `kind` but a `routines` array is a plan; never break one already saved.
  //  · ptNotes: private notes about a student, { [studentId]: text } — the student never sees it
  ptTemplates: [], ptNotes: {}
}
const clone = o => JSON.parse(JSON.stringify(o))

function loadState() {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) return Object.assign(clone(DEF), JSON.parse(raw))
  } catch (e) { /* ignore */ }
  return clone(DEF)
}

const hasData = st => !!((st.workouts || []).length || (st.routines || []).length || (st.bodyweight || []).length)

// Key-order-independent JSON, the same idea as canonJSON() in api/server.js: the objects being
// compared are rebuilt by clone() and by whichever screen last edited them, so the order the
// keys happen to sit in says nothing about whether anything changed.
const canon = v => {
  if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v)
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']'
  return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined)
    .map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}'
}
// The plan, and only the plan: `routines` + `week` is exactly what assignPlan() sends, so it is
// exactly what "is there something to assign?" may be answered from. Anything else a trainer
// happens to touch while a student is open (logging a weight, opening a sheet that writes a
// preference) goes nowhere near the student's profile, and must not light up a button that
// promises it will.
const planSnap = S => canon({ routines: S.routines || [], week: S.week || {} })

// Decide whether a pulled account state may replace the local saved state. A local active workout
// is deliberately carried forward: the server stores completed/saved state, while the in-progress
// session belongs to the device that is currently running it.
export function restoredStateFor(local, remote, dirty = false) {
  if (!remote || (hasData(local) && (dirty || (remote._ts || 0) < (local._ts || 0)))) return null
  const next = Object.assign(clone(DEF), remote)
  if (local.active) next.active = local.active
  return next
}

export const useStore = create((set, get) => {
  let pushTm = null
  let saveTm = null

  initReminderSync(() => get().S)

  // Mobile build: mirror the state into a file in the app's data directory (survives WebView
  // storage eviction) and keep the native reminder schedule in step with the weekly plan.
  const nativePersist = () => {
    clearTimeout(saveTm)
    saveTm = setTimeout(() => { saveTm = null; nativeSave(get().S); syncReminder(get().S) }, 800)
  }

  const persist = (S, push = true) => {
    S._ts = Date.now()
    // Template-edit context (a trainer BUILDING a library template from scratch through the
    // ordinary Plan/RoutineEdit screens): the S in memory is a throwaway scratch, not
    // this device's own profile. Exactly like a student context it lives in memory only — no
    // localStorage, no file mirror, no push to /api/data — and it leaves only through
    // saveTemplateEdit(), which writes the trainer's own profile directly. `dirty` is the same
    // snapshot compare the banner's "Save" is gated by. This must come first: it is mutually
    // exclusive with ctx, but keeping it above the ctx block makes that impossible to get wrong.
    if (get().tctx) {
      set({ S, tctx: { ...get().tctx, dirty: planSnap(S) !== get().tctx.snap } })
      return
    }
    // Student context (a trainer editing someone else's plan through the ordinary screens):
    // the edit is a draft that lives in memory only. Nothing about it may touch this device's
    // own profile — no localStorage, no file mirror — and it must never be pushed to
    // /api/data, which is the *trainer's* own state. It leaves only through assignPlan(),
    // deliberately, because the server pushes the student a notification for every write.
    // `dirty` is a comparison, not a flag: it is what enables "Assign", and a flag latched by
    // any write at all promised the student a change that assignPlan() would never send — and
    // stayed on after an edit was undone, so the only way to make the button honest again was
    // to leave and come back.
    if (get().ctx) {
      const ctx = get().ctx
      set({ S, ctx: { ...ctx, dirty: planSnap(S) !== ctx.snap } })
      return
    }
    registerCustom(S.customEx)
    localStorage.setItem(KEY, JSON.stringify(S))
    set({ S })
    if (MOBILE) nativePersist()
    if (push && get().user) {
      clearTimeout(pushTm)
      pushTm = setTimeout(() => get().pushState(), 1500)
    }
  }

  // A setting changed right before switching away/closing the tab must not get lost mid-debounce
  // (e.g. setting the reminder time then immediately backgrounding to test it). On mobile the
  // same applies to the file mirror — backgrounding is often the last thing before the OS
  // kills the app.
  document.addEventListener('visibilitychange', () => {
    // Coming back to the front is the moment a stale tab is most dangerous. A student who left
    // the app open while their trainer assigned them a plan is holding the state from before it,
    // and the first thing they touch pushes that straight back over the assignment. Re-pulling
    // here costs one GET on a tab that was in the background, and only when there is nothing
    // local at stake: no student context (the S in memory isn't this profile's), and no
    // gym_dirty (a write is already queued and pullState would have to resolve it, not this).
    if (document.visibilityState === 'visible') {
      if (get().user && !get().ctx && !get().tctx && localStorage.getItem('gym_dirty') !== '1') get().pullState()
      return
    }
    if (document.visibilityState !== 'hidden') return
    // In a student context the S in memory belongs to somebody else — flushing it would write
    // their plan into this device's mirror and push it as this profile's own state. A template-edit
    // context is the same shape of danger: the S in memory is a scratch template, not this profile.
    if (get().ctx || get().tctx) return
    if (MOBILE && saveTm) {
      clearTimeout(saveTm)
      saveTm = null
      nativeSave(get().S)
      syncReminder(get().S)
    }
    if (pushTm) {
      clearTimeout(pushTm)
      pushTm = null
      get().pushState()
    }
  })

  // Write the trainer's OWN profile straight to this device and sync it — the one path that has
  // to work while the S in memory belongs to somebody else. persist() and pushState() both act
  // on the S on screen, so in a student context they would mirror and upload the student's draft
  // as this profile's own state; neither can be used, and neither is. Fire-and-forget on
  // pushState's exact terms: a trainer mid-edit is not made to wait for their own sync, and a
  // failure leaves gym_dirty behind so the next ordinary write carries the change up with it.
  const saveOwn = async own => {
    own._ts = Date.now()
    localStorage.setItem(KEY, JSON.stringify(own))
    if (!get().user) return
    try { await api('/api/data', { method: 'PUT', body: JSON.stringify({ state: own }) }); localStorage.removeItem('gym_dirty') }
    catch (e) { localStorage.setItem('gym_dirty', '1') }
  }

  // Append a freshly built template onto the trainer's OWN profile — the one bit of write logic
  // that differs by where that profile happens to live, kept in one place so the two save methods
  // share it. In a student context get().S is the STUDENT's draft and the trainer's own profile is
  // the copy in localStorage, so the write has to go around persist()/pushState() (saveOwn writes
  // it straight, exactly as it did before this was reachable outside a context). With no context
  // open, get().S IS the trainer's own profile, so an ordinary update() persists and syncs it like
  // any other setting. Either way the built item is returned so the caller can report it.
  const addOwnTemplate = tpl => {
    if (get().ctx) {
      const own = loadState()
      own.ptTemplates = [...(own.ptTemplates || []), tpl]
      saveOwn(own)
    } else {
      get().update(s => { s.ptTemplates = [...(s.ptTemplates || []), tpl] })
    }
    return tpl
  }

  // Everything a sign-out leaves behind on this device, whichever way it was triggered.
  const clearLocalSession = () => {
    get().setUser(null)
    set({ ctx: null, tctx: null })   // a trainer signing out mid-context leaves with their own profile
    localStorage.removeItem('gym_guest')
    localStorage.removeItem('gym_dirty')
    localStorage.removeItem(KEY)
    persist(clone(DEF), false)
  }

  return {
    S: (() => { const s = loadState(); registerCustom(s.customEx); return s })(),
    user: (() => { try { return JSON.parse(localStorage.getItem('gym_user')) || null } catch { return null } })(),
    ready: false,
    needsMobileOnboarding: false,   // mobile build only — set true by boot() on a genuine first launch

    // Mutate a draft of S via producer fn, then persist + schedule sync.
    update(mut, push = true) {
      const S = clone(get().S)
      mut(S)
      persist(S, push)
    },
    replaceState(S, push = false) { persist(clone(S), push) },

    // Fires after the moments where losing local data would actually hurt — a workout just
    // logged, a routine just edited — not on every keystroke. No-op off mobile or with the
    // setting off; the private file mirror (nativePersist, above) already covers every change.
    autoBackupNow() {
      const S = get().S
      if (MOBILE && S.autoBackup) writeAutoBackup(S)
    },

    isGuest: () => localStorage.getItem('gym_guest') === '1',
    setGuest(v) { if (v) localStorage.setItem('gym_guest', '1'); else localStorage.removeItem('gym_guest'); set({}) },

    // Public config from /api/config (invite_only, allow_guest). null until the first successful
    // fetch — the login screen and boot both read it, so it is fetched once and cached here
    // rather than by each screen that happens to need it.
    config: null,
    async loadConfig() {
      if (get().config) return get().config
      try { const c = await api('/api/config'); set({ config: c }); return c }
      catch { return null }
    },

    setUser(u) {
      if (u) { localStorage.setItem('gym_user', JSON.stringify(u)); localStorage.removeItem('gym_guest') }
      else localStorage.removeItem('gym_user')
      set({ user: u })
    },

    /* ---------------------- personal trainer: student context ----------------------
       A trainer opens a student from /trainer and the ordinary Plan / RoutineEdit / Stats /
       History screens then read that student's data, because reusing them is the whole design —
       no second set of screens, no dashboard of its own. The swap is a plain S swap plus this
       marker: null when off, { id, name, snap, dirty } while a student is open. `snap` is the plan as it
       was loaded and `dirty` is "the plan on screen differs from it" — which is what the banner's
       "Assign" button is enabled by. The edits are never auto-synced anywhere. */
    ctx: null,

    /* ---------------------- personal trainer: template-edit context -------------------------
       The twin of `ctx`, for BUILDING a library template from scratch instead of editing a
       student's live plan. The trainer opens the Plan / RoutineEdit editors over a throwaway
       scratch S and the result is saved to their OWN ptTemplates — never assigned, never synced
       as a plan. null when off, { kind:'routine'|'plan', id, snap, dirty } while building. `id` is
       null for a brand-new template and the existing item's id when editing one. Mutually
       exclusive with `ctx`: you never build a template while looking at a student, so
       enterTemplateEdit no-ops if a student context is open. */
    tctx: null,

    async enterStudentCtx(id) {
      const r = await api('/api/trainer/student?id=' + encodeURIComponent(id))
      const own = get().S
      const sub = { unit: r.unit, routines: r.routines || [], week: r.week || {}, workouts: r.workouts || [] }
      if (r.bodyweight) sub.bodyweight = r.bodyweight     // absent unless the student opted in
      // DEF underneath so every key the screens read exists, but the three preferences App.jsx
      // applies to the document stay the trainer's: looking at a student is not a reason for
      // this phone to change theme, accent or language.
      const ctxS = Object.assign(clone(DEF), { theme: own.theme, accent: own.accent, lang: own.lang }, sub)
      ctxS._ts = r.lastSync || 0
      set({ S: ctxS, ctx: { id, name: r.user.name, snap: planSnap(ctxS), dirty: false } })
      return r
    },

    // The one way an edit made in a student context leaves the device. Throws with the server's
    // own message on a rejected plan (400) so the caller can put it straight in a toast.
    async assignPlan() {
      const ctx = get().ctx
      if (!ctx) throw new Error('no student context')
      const S = get().S
      const r = await api('/api/trainer/student/plan', {
        method: 'PUT',
        body: JSON.stringify({ id: ctx.id, routines: S.routines, week: S.week })
      })
      // The plan that just landed on the server is the new baseline. Recomputed against the S of
      // *now* rather than assumed clean, because an edit made while the PUT was in flight is a
      // real unassigned change and the button has to say so.
      const snap = planSnap(S)
      const cur = get().ctx
      if (cur && cur.id === ctx.id) set({ ctx: { ...cur, snap, dirty: planSnap(get().S) !== snap } })
      return r
    },

    // Back to the trainer's own profile. localStorage was never touched while the context was
    // open, so re-reading it is the restore — no copy of the trainer's state had to be held.
    exitStudentCtx() {
      if (!get().ctx) return
      const own = loadState()
      registerCustom(own.customEx)
      set({ S: own, ctx: null })
    },

    /* ---------------------- personal trainer: template-edit context -------------------------
       enterTemplateEdit / saveTemplateEdit / exitTemplateEdit are the template twin of
       enter/assign/exitStudentCtx above. Same three-part deal: entering leaves the trainer's
       stored profile untouched (the scratch is memory-only), editing goes nowhere but memory, and
       leaving restores the trainer from localStorage — which was never written. The only way a
       result leaves is saveTemplateEdit(), which writes the trainer's own ptTemplates directly
       (saveOwn), exactly like saveTemplate/saveRoutineTemplate do from a student context. */

    // Open a scratch S for building/editing a template and switch into a tctx. `id` null = a new
    // template; `id` set = edit an existing item from the trainer's own ptTemplates. Returns the id
    // of the routine to open (routine kind), or null (plan kind — the caller lands on /plan).
    // No-op (returns null) inside a student context: the two are mutually exclusive.
    enterTemplateEdit({ kind, id }) {
      if (get().ctx) return null
      // The scratch starts from DEF so every key the editors read exists, but keeps the trainer's
      // own theme/accent/lang so building a template never restyles their phone — same as a ctx.
      const own = loadState()
      const scratch = Object.assign(clone(DEF), { theme: own.theme, accent: own.accent, lang: own.lang })
      let routineId = null
      if (kind === 'routine') {
        routineId = uid()
        if (id) {
          const tpl = (own.ptTemplates || []).find(x => x.id === id)
          scratch.routines = [{ id: routineId, ...clone((tpl && tpl.routine) || {}) }]
        } else {
          scratch.routines = [{ id: routineId, name: t('New routine'), emoji: DEFAULT_GLYPH, ex: [] }]
        }
        scratch.week = {}
      } else {
        if (id) {
          const tpl = (own.ptTemplates || []).find(x => x.id === id)
          scratch.routines = clone((tpl && tpl.routines) || [])
          scratch.week = clone((tpl && tpl.week) || {})
        } else {
          scratch.routines = []
          scratch.week = {}
        }
      }
      registerCustom(scratch.customEx)
      // routineId is carried on the tctx too (not just returned): App.jsx renders the routine
      // editor directly off the router for a routine kind, so it reads the scratch routine id from
      // here rather than from a /plan/r/:id param. It is null for a plan kind.
      set({ S: scratch, tctx: { kind, id: id || null, routineId, snap: planSnap(scratch), dirty: false } })
      return routineId
    },

    // Save the scratch on screen as a template under the trainer's OWN profile. Returns the stored
    // item, or null when there is nothing worth keeping (a routine with no exercises, a plan whose
    // routines are all empty). Editing (tctx.id set) replaces the item with that id and preserves
    // its `created`; a new template is pushed with a fresh id and `created` of now.
    saveTemplateEdit(name) {
      const tctx = get().tctx
      if (!tctx) return null
      const S = get().S
      const own = loadState()
      const prev = tctx.id ? (own.ptTemplates || []).find(x => x.id === tctx.id) : null
      const created = prev ? prev.created : Date.now()
      const nm = String(name || '').trim().slice(0, 60)
      let item
      if (tctx.kind === 'routine') {
        // The single routine of a routine-kind scratch. No exercises → nothing to keep.
        const r = (S.routines || [])[0]
        if (!r || !(r.ex || []).length) return null
        item = {
          id: tctx.id || uid(), name: nm || r.name || t('New routine'), created, kind: 'routine',
          // No routine id and no assignedBy: a template is not an assignment — both are minted at
          // the far end (applyTemplate gives a fresh id, the server stamps assignedBy on assign).
          routine: { name: r.name, emoji: r.emoji, ex: clone(r.ex), ...(r.prog ? { prog: r.prog } : {}), ...(r.excludeFromProgression ? { excludeFromProgression: true } : {}) }
        }
      } else {
        // Drop empty routines (the server rejects them on assign) and strip assignedBy, exactly as
        // saveTemplate does; prune the week to the routines that survive.
        const routines = clone((S.routines || []).filter(r => (r.ex || []).length))
          .map(({ assignedBy, ...r }) => r)
        if (!routines.length) return null
        const ids = new Set(routines.map(r => r.id))
        const week = {}
        for (const [d, rid] of Object.entries(S.week || {})) if (ids.has(rid)) week[d] = rid
        item = { id: tctx.id || uid(), name: nm || t('My plan'), created, kind: 'plan', routines, week }
      }
      own.ptTemplates = prev
        ? (own.ptTemplates || []).map(x => (x.id === tctx.id ? item : x))
        : [...(own.ptTemplates || []), item]
      saveOwn(own)
      return item
    },

    // Back to the trainer's own profile. localStorage was never touched while the scratch was open
    // (saveTemplateEdit writes it directly, then this re-reads it), so re-loading is the restore.
    exitTemplateEdit() {
      if (!get().tctx) return
      const own = loadState()
      registerCustom(own.customEx)
      set({ S: own, tctx: null })
    },

    /* ---------------------- personal trainer: plan templates -------------------------------
       A template is a plan the trainer keeps for themselves — routines + week in exactly the
       shape assignPlan() sends, so one applied to a student passes the server's validation as
       it stands. They always belong to the TRAINER, but a template can now be built from either
       side: a student's plan while a context is open (the original flow), or the trainer's own
       plan with no context (discoverable from the Plan screen and from /trainer). The
       source of routines is always get().S — a student's draft in a context, the trainer's own
       plan outside one — and the destination is always the trainer's own ptTemplates; only HOW
       it is written differs, and addOwnTemplate() above owns that branch. Nothing here may touch
       get().S unless it is a student's draft being deliberately replaced (applyTemplate, which
       stays context-only — there is nobody to assign to on your own Plan screen). */

    // The trainer's own templates, wherever their profile happens to be right now: in memory
    // outside a student context, in localStorage while one is open.
    ownTemplates() { return ((get().ctx ? loadState() : get().S).ptTemplates) || [] },

    // Save the plan on screen as a template under the trainer's own profile — a student's plan in
    // a context, the trainer's own plan outside one. Returns the stored item, or null
    // when no routine survives the empty-drop below (nothing worth keeping).
    saveTemplate(name) {
      const S = get().S
      // Drop routines with no exercises before storing, the same discard catalogueOnly() makes on
      // import: the server rejects an empty routine (routine needs 1-20 exercises), so keeping one
      // in a template only defers that 400 to the Assign after it is applied — long after the
      // trainer chose the name. If nothing survives there is no template to save; the caller says so.
      // `assignedBy` is stripped: a template is not an assignment, so its routines carry no author
      // until they are actually assigned to a student (the server stamps it then). Without this a
      // plan template showed a premature "PT" badge on apply, while a routine template — which
      // never stores assignedBy — did not; both now read the same before Assign.
      const routines = clone((S.routines || []).filter(r => (r.ex || []).length))
        .map(({ assignedBy, ...r }) => r)
      if (!routines.length) return null
      const ids = new Set(routines.map(r => r.id))
      const week = {}
      for (const [d, rid] of Object.entries(S.week || {})) if (ids.has(rid)) week[d] = rid
      const tpl = {
        id: uid(), name: String(name || '').trim().slice(0, 60), created: Date.now(),
        kind: 'plan', routines, week
      }
      return addOwnTemplate(tpl)
    },

    // Save ONE routine on screen as a reusable block under the trainer's own profile — the
    // second, finer-grained kind of template, from a student's plan in a context or the
    // trainer's own plan outside one. Same destination as saveTemplate via addOwnTemplate.
    // Returns the stored item, or null when there is no such routine or the routine has no
    // exercises (an empty routine is nothing to keep, and the server would reject it on assign
    // anyway). The stored routine carries no `id` and no `assignedBy` — it is a template, not an
    // assignment; both are minted at the far end (applyTemplate gives it a fresh id, the server
    // stamps assignedBy).
    saveRoutineTemplate(routineId, name) {
      const r = (get().S.routines || []).find(x => x.id === routineId)
      if (!r || !(r.ex || []).length) return null
      const tpl = {
        id: uid(), name: String(name || '').trim().slice(0, 60), created: Date.now(),
        kind: 'routine',
        routine: { name: r.name, emoji: r.emoji, ex: clone(r.ex), ...(r.prog ? { prog: r.prog } : {}), ...(r.excludeFromProgression ? { excludeFromProgression: true } : {}) }
      }
      return addOwnTemplate(tpl)
    },

    // Put a template onto the student's draft. An ordinary update(), so the banner's "Assign"
    // lights up through the usual snapshot compare and nothing reaches the student until the
    // trainer says so. Cloned on the way in: the draft is edited from here on, and a shared
    // object would rewrite the template as the trainer works. Returns { kind, routineId } on
    // success (truthy), false when the id is not found — so the caller can branch the UI and,
    // for a routine, offer to place the routine it just created. Two kinds:
    //  · plan (or a legacy item with no kind): REPLACES routines + week — the caller confirms
    //    first, because this throws away the plan currently on screen.
    //  · routine: ADDS a copy as a new routine with a fresh id, touching nothing else — no week
    //    day, no existing routine. Additive, so no confirmation is needed.
    applyTemplate(id) {
      if (!get().ctx) return false
      const tpl = (loadState().ptTemplates || []).find(x => x.id === id)
      if (!tpl) return false
      const kind = tpl.kind || 'plan'
      if (kind === 'routine') {
        const routineId = uid()
        get().update(s => { s.routines = [...(s.routines || []), { id: routineId, ...clone(tpl.routine || {}) }] })
        return { kind, routineId }
      }
      get().update(s => { s.routines = clone(tpl.routines || []); s.week = clone(tpl.week || {}) })
      return { kind, routineId: null }
    },

    // Housekeeping on the trainer's own profile, so it exists only outside a student context —
    // where update() writes this device's state like any other setting.
    deleteTemplate(id) {
      if (get().ctx) return
      get().update(s => { s.ptTemplates = (s.ptTemplates || []).filter(x => x.id !== id) })
    },

    /* ---------------------- personal trainer: private notes -------------------------------
       What the trainer keeps about a student — an injury, a goal, what to look at next week.
       It never travels: the only thing that leaves a student context is assignPlan(), which
       sends routines + week and nothing else, and this is written from /trainer with no context
       open at all. So it is an ordinary update() on the trainer's own profile; the guard is here
       so that stays true if the sheet ever becomes reachable from somewhere else.
       An emptied note is a deleted key rather than a stored empty string, so "has a note" stays
       the plain truthiness test the student list marks its rows with. A note whose student is
       later unlinked is deliberately left where it is — re-linking the same person brings it
       back, and losing it is the failure that cannot be undone. */
    setStudentNote(id, text) {
      if (get().ctx || !id) return
      const v = String(text || '').trim().slice(0, 2000)
      get().update(s => {
        s.ptNotes = s.ptNotes || {}
        if (v) s.ptNotes[id] = v
        else delete s.ptNotes[id]
      })
    },

    async pushState() {
      if (!get().user || get().ctx || get().tctx) return
      clearTimeout(pushTm)
      try { await api('/api/data', { method: 'PUT', body: JSON.stringify({ state: get().S }) }); localStorage.removeItem('gym_dirty') }
      catch (e) { localStorage.setItem('gym_dirty', '1') }
    },
    async pullState() {
      if (get().ctx || get().tctx) return   // the S in memory is a student's/a scratch template — nothing to reconcile with
      try {
        const { state } = await api('/api/data')
        const S = get().S
        const dirty = localStorage.getItem('gym_dirty') === '1'
        const restored = restoredStateFor(S, state, dirty)
        if (restored) {
          persist(restored, false)
        } else if (hasData(S)) { await get().pushState() }
      } catch (e) { /* offline — keep local */ }
    },

    async signOut() {
      try { await get().pushState(); await api('/api/logout', { method: 'POST', body: '{}' }) } catch (e) { /* */ }
      clearLocalSession()
    },

    // Mobile-only ("connect to my server" onboarding, see App.jsx's needsMobileOnboarding).
    // Picking local — even before there's any data — persists the choice so onboarding never
    // asks again.
    async chooseLocalMode() {
      await chooseLocal()
      set({ needsMobileOnboarding: false })
    },
    // Redeems the pairing code shown in the browser (Settings → "Pair the mobile app") and
    // switches this device over to that account, same as signing in on the web does.
    async connectToServer(url, code) {
      const user = await connect(url, code)   // throws on a bad URL/expired code — caller shows it
      get().setUser(user)
      await get().pullState()
      syncReminder(get().S)
      set({ needsMobileOnboarding: false })
    },
    // Leaves remote mode and drops cleanly back to local-only, without losing whatever was last
    // synced (signOut() already pushes before it clears).
    async disconnectServer() {
      await get().signOut()
      await forgetRemote()
      get().setGuest(true)
      set({ ready: true })
    },

    // "Sign out everywhere": the server bumps this profile's session version, which kills every
    // session it has on any device — this browser included, so the app has to end up exactly
    // where a normal signOut leaves it. Unlike signOut the request is NOT swallowed: if it fails
    // the sessions elsewhere are all still valid, and wiping this device's copy of the data
    // would sign the user out of the one place the bump didn't reach. Caller reports the error.
    async signOutAll() {
      await get().pushState()   // never throws — stores gym_dirty and moves on when offline
      await api('/api/logout/all', { method: 'POST', body: '{}' })
      clearLocalSession()
    },

    // Demo build only: drop the seeded example profile back in (Settings → "Reset demo data").
    // Dynamic import so the generator never ships in a self-hosted bundle.
    async resetDemo() {
      const { buildDemoState } = await import('../lib/demoSeed.js')
      localStorage.removeItem('gym_dirty')
      persist(Object.assign(clone(DEF), buildDemoState()), false)
    },

    // Boot: ask the server who we are, then pull.
    async boot() {
      // Mobile build: no backend by default — restore from the file mirror (the durable copy;
      // localStorage may have been evicted since the last run) and go straight in. Unless this
      // device was paired to a server ("connect to my server" mode, lib/remote.js), in which
      // case it behaves exactly like the signed-in web flow below, straight from here.
      if (MOBILE) {
        const remote = await loadRemote()
        if (remote?.mode === 'remote') {
          setRemoteAuth(remote.base, remote.token)
          try {
            const me = await api('/api/me')   // also catches a token revoked elsewhere (sign out everywhere)
            get().setUser(me.user)
            await get().pullState()
          } catch (e) {
            if (e.status === 401) { await forgetRemote(); get().setGuest(true) }
            else get().setUser(remote.user)   // offline — keep going from the last-synced local copy
          }
          syncReminder(get().S)
          set({ ready: true })
          return
        }
        const saved = await nativeLoad()
        const S = get().S
        if (saved && (!hasData(S) || (saved._ts || 0) >= (S._ts || 0))) {
          persist(Object.assign(clone(DEF), saved), false)
        } else if (hasData(S)) {
          nativeSave(S)   // first run after an update from a file-less version: seed the mirror
        }
        get().setGuest(true)
        syncReminder(get().S)
        // Only a genuinely first launch — nothing chosen yet and nothing to lose either — offers
        // the choice. Picking local (even with no data yet) persists that choice below and this
        // never asks again.
        set({ ready: true, needsMobileOnboarding: !remote && !hasData(get().S) })
        return
      }
      // Demo build (GitHub Pages): no backend at all — seed once, stay in guest mode.
      if (DEMO) {
        if (!localStorage.getItem(DEMO_SEEDED)) {
          localStorage.setItem(DEMO_SEEDED, '1')
          await get().resetDemo()
        }
        get().setGuest(true)
        set({ ready: true })
        return
      }
      // Guests never authenticate, so an instance that turned guest mode off has no request to
      // refuse — the only way the switch reaches someone already inside is here, on their next
      // boot. Ending the session needs a positive `allow_guest: false`; see lib/guest.js for why
      // an unreachable server must not be allowed to lock anyone out (#42).
      const cfg = await get().loadConfig()
      if (!guestAllowed(cfg)) get().setGuest(false)
      try {
        const me = await api('/api/me')
        get().setUser(me.user)
        await get().pullState()
        // Re-stamp the reminder's timezone on every load — keeps it correct if you're travelling,
        // without needing to revisit Settings.
        const tz = localTZ()
        if (get().S.reminder?.on && get().S.reminder.tz !== tz) {
          get().update(s => { s.reminder = { ...s.reminder, tz } })
        }
      } catch (e) {
        if (e.status === 401) get().setUser(null)
      }
      set({ ready: true })
    }
  }
})

export { hasData }