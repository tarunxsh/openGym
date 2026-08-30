import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { confirmSheet } from '../sheets.jsx'
import { Button } from './ui.jsx'

// The one thing that tells a trainer the screen below belongs to somebody else. It sits above
// every view while a student context is open (App.jsx), because the screens themselves are the
// trainer's own Plan/Stats/History and look identical either way — the banner is the difference.
//
// "Assign" is the only way a plan reaches the student: nothing in a student context auto-syncs,
// so the button is the deliberate act, and it stays disabled until there is actually an edit.
export default function CtxBanner() {
  const nav = useNavigate()
  const ctx = useStore(s => s.ctx)
  const assignPlan = useStore(s => s.assignPlan)
  const exitStudentCtx = useStore(s => s.exitStudentCtx)
  const toast = useUI(s => s.toast)

  // A student context lives in memory only, so a reload — or a closed tab, or the back gesture
  // that leaves the app — takes an unassigned plan with it and there is nothing left to recover
  // it from. The browser's own "leave site?" prompt is the only thing that can interrupt those,
  // and it is armed only while there is actually something to lose.
  const dirty = !!ctx?.dirty
  useEffect(() => {
    if (!dirty) return
    const warn = e => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  if (!ctx) return null

  const assign = async () => {
    try { await assignPlan(); toast(t('Plan assigned to {0}', ctx.name)) }
    // The server's message names what it refused ('routine "Push" needs 1-20 exercises') but
    // says nothing about what was being attempted, which on its own reads like a bug report.
    catch (e) { toast(e.message ? t('Could not assign: {0}', e.message) : t('Could not assign the plan')) }
  }
  const leave = () => { exitStudentCtx(); nav('/trainer') }
  const onLeave = () => {
    if (!ctx.dirty) { leave(); return }
    confirmSheet({
      title: t('Leave without assigning?'),
      message: t('The changes you made to this plan are not on their profile yet.'),
      confirmText: t('Leave'), danger: true, onConfirm: leave,
    })
  }

  return <div className="row between" style={{
    background: 'var(--acc-soft)', border: '1px solid var(--acc-line)',
    borderRadius: 'var(--r-card)', padding: '10px 12px', marginBottom: 14, gap: 10,
  }}>
    <div style={{ flex: 1, minWidth: 0 }}>
      <div className="small" style={{ fontWeight: 600 }}>{t('Viewing {0}', ctx.name)}</div>
      <div className="dim" style={{ fontSize: '.72rem' }}>{t('Changes in Plan are assigned to their profile')}</div>
    </div>
    <Button variant="primary" size="sm" disabled={!ctx.dirty} onClick={assign}>{t('Assign')}</Button>
    <Button size="sm" onClick={onLeave}>{t('Leave')}</Button>
  </div>
}
