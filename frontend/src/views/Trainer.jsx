import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { api } from '../lib/api.js'
import { fmtDate, fmtDur } from '../lib/format.js'
import { t } from '../lib/i18n.js'
import { confirmSheet, planTemplatesSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'

// "My students" — the only new screen the personal trainer feature adds (spec §7): everything
// else a trainer does happens on the existing Plan/Stats/History screens, inside a student
// context. Deliberately built as a mirror of views/Admin.jsx — same 15s presence poll, same
// "Training now" card, same row shape — because it answers the same question about a smaller
// set of people. Unlike Admin this IS end-user surface, so every string is translated.

const rel = ts => {
  if (!ts) return t('never')
  const s = Math.max(0, (Date.now() - ts) / 1000)
  if (s < 60) return t('just now')
  if (s < 3600) return t('{0}m ago', Math.floor(s / 60))
  if (s < 86400) return t('{0}h ago', Math.floor(s / 3600))
  return t('{0}d ago', Math.floor(s / 86400))
}

const liveLine = live => live.name + ' · ' + t('ex {0}/{1}', live.exIdx, live.exTotal)
  + ' · ' + t('{0}/{1} sets', live.setsDone, live.setsTotal)

// The code is the whole point of the sheet, so it is the biggest thing on it — read out loud or
// photographed as often as it is copied, which is why it is set large and monospaced rather than
// only being copyable.
function InviteSheet({ code, close }) {
  const toast = useUI(s => s.toast)
  const copy = () => { navigator.clipboard?.writeText(code).catch(() => {}); toast(t('Code copied')) }
  return <>
    <h3>{t('Invite a student')}</h3>
    <div className="muted small" style={{ marginBottom: 14 }}>{t('Give them this code — they enter it in Settings to link with you.')}</div>
    <button className="lrow tap" onClick={copy} style={{ justifyContent: 'center' }}>
      <span style={{
        fontFamily: 'ui-monospace,SFMono-Regular,Menlo,monospace', fontSize: 22,
        fontWeight: 600, letterSpacing: '.08em', wordBreak: 'break-all',
      }}>{code}</span>
    </button>
    {/* Both limits matter before the code is handed over, not after: one student is what it is
        worth, and "I'll send it next week" is what makes it fail silently. */}
    <div className="dim small" style={{ marginTop: 8, textAlign: 'center' }}>{t('The code is single-use and expires in 14 days.')}</div>
    <div style={{ height: 12 }} />
    <Button variant="primary" icon="link" onClick={copy}>{t('Copy code')}</Button>
    <div style={{ height: 8 }} />
    <Button variant="ghost" className="dim" onClick={close}>{t('Done')}</Button>
  </>
}

// A private note about one student — the trainer's own memory of what to watch, not a
// message. It is written from here, with no student context open, so it is an ordinary write to
// the trainer's own profile: there is no path by which it could reach the student, whose only
// channel from this side is an assigned plan (routines + week, and nothing else).
function NoteSheet({ student, close }) {
  const setStudentNote = useStore(s => s.setStudentNote)
  const toast = useUI(s => s.toast)
  const [v, setV] = useState(() => useStore.getState().S.ptNotes?.[student.id] || '')
  const save = () => {
    const text = v.trim()
    setStudentNote(student.id, text)
    close()
    // Clearing the box is how a note is deleted, so it is not reported as a save.
    toast(text ? t('Note saved') : t('Note removed'))
  }
  return <>
    <h3>{t('Note about {0}', student.name)}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{t('Only you can see this — it is never sent to {0}.', student.name)}</div>
    <textarea className="input" rows={5} maxLength={2000} placeholder={t('Injuries, goals, what to check next session…')}
      value={v} onChange={e => setV(e.target.value)} />
    <div style={{ height: 14 }} />
    <Button variant="primary" onClick={save}>{t('Save')}</Button>
  </>
}

export default function Trainer() {
  const nav = useNavigate()
  const user = useStore(s => s.user)
  // The trainer's own state: their notes about these people and the plan templates they keep.
  // Both are theirs, not the students' — nothing here is fetched from the server per student.
  const own = useStore(s => s.S)
  const enterStudentCtx = useStore(s => s.enterStudentCtx)
  const toast = useUI(s => s.toast)
  const openSheet = useUI(s => s.openSheet)
  const [students, setStudents] = useState(null)

  const load = () => api('/api/trainer/students')
    .then(d => setStudents(d.students))
    .catch(e => toast(e.message || t('Could not load your students')))
  // Same 15s poll as the admin dashboard: it is what keeps "Training now" honest without a
  // manual refresh, and a handful of students costs the server one state read each.
  useEffect(() => {
    if (!user?.trainer) return
    load()
    const iv = setInterval(load, 15000)
    return () => clearInterval(iv)
  }, [])
  // The role is a switch in Settings and it can go off while this screen is open — on another
  // device, or in the tab behind this one. Rendering nothing left a blank page under a tab bar,
  // which reads as a crash; saying what happened and offering the switch back is the whole fix.
  if (!user?.trainer) return <div className="narrow">
    <div className="hdr"><h1 style={{ margin: 0 }}>{t('My students')}</h1></div>
    <div className="empty"><div className="ico"><Icon name="person" /></div>{t('You are no longer a trainer')}</div>
    <Button icon="settings" onClick={() => nav('/settings')}>{t('Settings')}</Button>
  </div>

  const open = async s => {
    try { await enterStudentCtx(s.id); nav('/plan') }
    catch (e) { toast(e.message || t('Could not open {0}', s.name)) }
  }
  const invite = () => api('/api/trainer/invites/new', { method: 'POST', body: '{}' })
    .then(({ code }) => openSheet(close => <InviteSheet code={code} close={close} />))
    .catch(e => toast(e.message || t('Could not create an invite code')))
  const unlink = s => confirmSheet({
    title: t('Remove {0}?', s.name),
    message: t('They keep their plan and their history — you simply stop following their training.'),
    confirmText: t('Remove'), danger: true,
    onConfirm: () => api('/api/trainer/student', { method: 'DELETE', body: JSON.stringify({ id: s.id }) })
      .then(() => { toast(t('{0} removed', s.name)); load() })
      .catch(e => toast(e.message || t('Could not remove {0}', s.name))),
  })

  const notes = own.ptNotes || {}
  const templates = own.ptTemplates || []
  const live = (students || []).filter(s => s.live)

  return <div className="narrow">
    <div className="hdr">
      <button className="iconbtn" onClick={() => nav('/settings')} aria-label={t('Settings')}><Icon name="chevronLeft" /></button>
      <div style={{ flex: 1, marginLeft: 8 }}><h1 style={{ margin: 0 }}>{t('My students')}</h1>
        {/* Same shape as exCount() in lib/format.js — two keys picked by the count, which is as
            far as this app's plurals go and as far as they need to for a number this small. */}
        <div className="sub">{students ? t(students.length === 1 ? '{0} student' : '{0} students', students.length) : t('Loading…')}</div></div>
      <button className="iconbtn" onClick={load} aria-label={t('Refresh')}><Icon name="reset" /></button>
    </div>

    {live.length > 0 && <div className="card" style={{ borderColor: 'var(--acc)' }}>
      <h2 className="row" style={{ margin: '0 0 8px', gap: 6 }}><Icon name="dot" style={{ fontSize: 10, color: 'var(--green)' }} />{t('Training now')}</h2>
      {live.map(s => <div key={s.id} className="row between" style={{ padding: '8px 2px', borderBottom: '1px solid var(--sep)' }} onClick={() => open(s)}>
        <div style={{ flex: 1, minWidth: 0 }}><div className="small" style={{ fontWeight: 600 }}>{s.name}</div>
          <div className="dim" style={{ fontSize: '.72rem' }}>{liveLine(s.live)}</div></div>
        <span className="tag acc">{fmtDur(Date.now() - s.live.startedAt)}</span>
      </div>)}
    </div>}

    <div className="row between" style={{ marginBottom: 10 }}>
      <h4 className="sec" style={{ margin: 0 }}>{t('Students')}</h4>
      <Button size="sm" variant="tinted" icon="link" onClick={invite}>{t('Invite a student')}</Button>
    </div>

    <div className="list">
      {(students || []).map(s => <div key={s.id} className="item" onClick={() => open(s)}>
        <div className="grow" style={{ flex: 1, minWidth: 0 }}>
          <div className="tt">{s.live && <Icon name="dot" style={{ fontSize: 9, color: 'var(--green)', display: 'inline-block', marginRight: 5 }} />}{s.name}</div>
          <div className="ss">{s.live
            ? t('training now') + ' · ' + s.live.name
            : t('{0} workouts', s.workouts) + (s.lastWorkout ? ' · ' + t('last {0}', fmtDate(s.lastWorkout)) : '') + ' · ' + t('synced {0}', rel(s.lastSync))}</div>
        </div>
        {/* The note is about this person rather than part of what the row says, so it hangs off
            the row as its own control — with the same 44×44 target and margin as the trash it
            sits next to, which is what keeps a near-miss on any of the three from landing on
            another. The accent is the only thing that says a note is already there: a marker
            inside the row would compete with "training now". */}
        <button className="iconbtn" style={{ width: 44, height: 44, borderRadius: 12, fontSize: 15, color: notes[s.id] ? 'var(--acc)' : 'var(--label-2)' }}
          onClick={e => { e.stopPropagation(); openSheet(close => <NoteSheet student={s} close={close} />) }}
          aria-label={t('Note')}><Icon name="pencil" /></button>
        {/* Unlinking is destructive and the row itself is the way in, so the action gets its
            own hit target rather than a swipe or a long-press nobody discovers. 44×44 is the
            floor for a thumb, and it is spent on padding around a 15px icon rather than on a
            bigger glyph — a large trash can next to a name reads as a threat. The margin is
            what keeps a near-miss on the row from landing here instead. */}
        <button className="iconbtn" style={{ width: 44, height: 44, borderRadius: 12, fontSize: 15, color: 'var(--red)', margin: '0 2px 0 6px' }}
          onClick={e => { e.stopPropagation(); unlink(s) }} aria-label={t('Remove')}><Icon name="trash" /></button>
        <Icon name="chevronRight" className="chev" />
      </div>)}
      {students && !students.length && <div className="empty"><div className="ico"><Icon name="person" /></div>
        {t('No students yet.')}<br />{t('Invite someone with a code and they show up here.')}</div>}
    </div>

    {/* The trainer's own half of the feature: plans they keep, rather than people they follow.
        One is saved and applied from inside a student context (Plan → tools); this is where they
        are listed and thrown away, which is the one thing that has to happen with no context
        open — there, the state on screen is the trainer's own and a delete is an ordinary write. */}
    <div className="list" style={{ marginTop: 18 }}>
      <div className="item" onClick={planTemplatesSheet}>
        <span className="lrow-i"><Icon name="clipboard" /></span>
        <div className="grow"><div className="tt">{t('Plan templates')}</div>
          <div className="ss">{t(templates.length === 1 ? '{0} template' : '{0} templates', templates.length)}</div></div>
        <Icon name="chevronRight" className="chev" />
      </div>
    </div>
  </div>
}
