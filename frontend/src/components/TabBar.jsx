import { useLocation, useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { effectiveRoutine } from '../lib/history.js'
import { todayISO } from '../lib/format.js'
import { t } from '../lib/i18n.js'
import Icon from './Icon.jsx'

export default function TabBar({ onStart }) {
  const nav = useNavigate()
  const loc = useLocation()
  const S = useStore(s => s.S)
  const user = useStore(s => s.user)
  const ctx = useStore(s => s.ctx)
  const tctx = useStore(s => s.tctx)
  const isGuest = useStore(s => s.isGuest())
  if (!user && !isGuest) return null
  // Building a library template: no user navigation at all — the TemplateBanner's
  // Save/Cancel are the only ways out, so a stray tap can't leave the scratch stranded on a
  // screen with no banner. Deliberately hidden rather than trimmed.
  if (tctx) return null
  const cur = loc.pathname.split('/')[1] || 'home'
  const on = k => cur === k || (cur === 'history' && k === 'stats') || (cur === 'settings' && k === 'home')

  const startWorkout = () => {
    if (!S.active) {
      const r = effectiveRoutine(S, todayISO())
      if (r && r.ex.length) { onStart(r.id); return }
    }
    nav('/workout')
  }
  const Tab = ({ k, icon, to, label }) => (
    <button className={on(k) ? 'on' : ''} onClick={() => nav(to)}>
      <Icon name={icon} /><span>{label}</span>
    </button>
  )

  // Student context: only what a trainer may look at on someone else's profile. No Home (this
  // device's own dashboard), no Settings, no exercise library, and above all no Start — a
  // trainer must never be one tap away from logging a workout into a student's history.
  // History keeps hanging off Stats, exactly as on(): the same two tabs, one fewer decision.
  if (ctx) return (
    <nav id="tabbar">
      <Tab k="plan" icon="calendar" to="/plan" label={t('Plan')} />
      <Tab k="stats" icon="chart" to="/stats" label={t('Stats')} />
    </nav>
  )

  return (
    <nav id="tabbar">
      <Tab k="home" icon="house" to="/home" label={t('Home')} />
      <Tab k="plan" icon="calendar" to="/plan" label={t('Plan')} />
      <button className={'start' + (S.active ? ' rec' : '')} onClick={startWorkout}>
        <span className="cir"><Icon name={S.active ? 'play' : 'dumbbell'} /></span>
        <span>{S.active ? t('Resume') : t('Start')}</span>
      </button>
      <Tab k="stats" icon="chart" to="/stats" label={t('Stats')} />
      <Tab k="library" icon="list" to="/library" label={t('Exercises')} />
    </nav>
  )
}
