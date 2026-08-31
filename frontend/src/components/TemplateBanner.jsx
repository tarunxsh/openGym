import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { confirmSheet, templateNameSheet } from '../sheets.jsx'
import { Button } from './ui.jsx'

// The twin of CtxBanner, shown while a trainer is BUILDING a library template from scratch.
// It sits above every view in a template-edit context (App.jsx), because the screens
// below are the ordinary Plan / RoutineEdit and look identical either way — the banner is what
// says "this is a template, not a plan you'll assign", and it carries the only two ways out.
//
// "Save" is the deliberate act, exactly like "Assign" is for a student: the scratch lives in
// memory only and nothing auto-persists, so the template reaches the trainer's library only when
// they press it. It is disabled until there is something worth keeping.
export default function TemplateBanner() {
  const nav = useNavigate()
  const S = useStore(s => s.S)
  const tctx = useStore(s => s.tctx)
  const saveTemplateEdit = useStore(s => s.saveTemplateEdit)
  const exitTemplateEdit = useStore(s => s.exitTemplateEdit)
  const toast = useUI(s => s.toast)

  // A scratch template lives in memory only, so a reload or a closed tab takes an unsaved template
  // with it — same as an unassigned student plan. Arm the browser's "leave site?" prompt only when
  // there is actually something to lose.
  const dirty = !!tctx?.dirty
  useEffect(() => {
    if (!dirty) return
    const warn = e => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  if (!tctx) return null

  // What can actually be saved: a routine needs one exercise, a plan needs one non-empty routine.
  // This is the same test saveTemplateEdit() applies before it returns null, mirrored here so the
  // button reflects it live as the trainer builds.
  const canSave = tctx.kind === 'routine'
    ? !!(S.routines?.[0] && (S.routines[0].ex || []).length)
    : (S.routines || []).some(r => (r.ex || []).length)

  // routine + new → "New routine", plan + new → "New plan", editing an existing one → "Editing template".
  const title = tctx.id ? t('Editing template')
    : tctx.kind === 'routine' ? t('New routine') : t('New plan')

  const finishSave = name => {
    const item = saveTemplateEdit(name)
    // canSave gates the button, but a race (the last exercise removed while the name sheet is open)
    // can still leave nothing to save — say why with the same message the save chooser uses.
    if (!item) { toast(tctx.kind === 'routine' ? t('Add an exercise to this routine first') : t('Add at least one routine with exercises first')); return }
    toast(t('Saved to your library'))
    exitTemplateEdit()
    nav('/trainer')
  }
  const onSave = () => {
    if (!canSave) return
    const prefill = tctx.kind === 'routine' ? (S.routines?.[0]?.name || '') : t('My plan')
    templateNameSheet(prefill, finishSave)
  }

  const leave = () => { exitTemplateEdit(); nav('/trainer') }
  const onCancel = () => {
    if (!tctx.dirty) { leave(); return }
    confirmSheet({
      title: t('Discard template?'),
      message: t('Your changes to this template will be lost.'),
      confirmText: t('Discard'), danger: true, onConfirm: leave,
    })
  }

  return <div className="row between" style={{
    background: 'var(--acc-soft)', border: '1px solid var(--acc-line)',
    borderRadius: 'var(--r-card)', padding: '10px 12px', marginBottom: 14, gap: 10,
  }}>
    <div style={{ flex: 1, minWidth: 0 }}>
      <div className="small" style={{ fontWeight: 600 }}>{title}</div>
      <div className="dim" style={{ fontSize: '.72rem' }}>{t('Saved to your library, not to any student')}</div>
    </div>
    <Button variant="primary" size="sm" disabled={!canSave} onClick={onSave}>{t('Save')}</Button>
    <Button size="sm" onClick={onCancel}>{t('Cancel')}</Button>
  </div>
}
