import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { DAYN, uid, exCount } from '../lib/format.js'
import { t } from '../lib/i18n.js'
import { dayAssignSheet, loadStarterPlan, planToolsSheet, planCtxToolsSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'
import { tappable } from '../lib/use-sheet-keyboard.js'
import { glyphOf, DEFAULT_GLYPH } from '../lib/glyphs.js'

export default function Plan() {
  const nav = useNavigate()
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)
  const ctx = useStore(s => s.ctx)
  const tctx = useStore(s => s.tctx)

  const addRoutine = () => {
    const r = { id: uid(), name: t('New routine'), emoji: DEFAULT_GLYPH, ex: [] }
    update(s => { s.routines.push(r) })
    nav('/plan/r/' + r.id)
  }

  return <>
    <div className="hdr">
      {/* This is the trainer's own Plan screen showing somebody else's plan, so "Your" is a lie
          the banner above can't undo on its own — the header has to say whose week this is. */}
      <div><h1>{t('Plan')}</h1><div className="sub">{ctx ? t('{0}\'s weekly routine', ctx.name) : t('Your weekly routine')}</div></div>
      {/* Two different sheets behind one button. The ordinary one is "Share YOUR plan": it
          exports the routines on screen under the signed-in user's name — the trainer's, on the
          student's plan — and its other half imports a file straight into them, so neither is a
          thing to offer about someone else. In a context it opens the trainer's set instead:
          templates, and a file in or out of the plan they are looking at. Hidden
          entirely while building a library template: every one of those actions is about
          a real profile, and run against the scratch they would silently go nowhere. */}
      {!tctx && <button className="iconbtn" onClick={ctx ? planCtxToolsSheet : planToolsSheet}
        aria-label={ctx ? t('Plan tools') : t('Share your plan')} title={ctx ? t('Plan tools') : t('Share your plan')}><Icon name="upload" /></button>}
    </div>
    <div className="cols"><div>
      <h4 className="sec">{t('Week schedule')}</h4>
      <div className="list" style={{ display: 'flex', flexDirection: 'column' }}>
        {[1, 2, 3, 4, 5, 6, 0].map(d => {
          const r = S.routines.find(x => x.id === S.week[d])
          return <div key={d} className="item" {...tappable(() => dayAssignSheet(d))}>
            <div className="grow"><div className="tt">{t(DAYN[d])}</div></div>
            {r ? <span className="tag acc"><Icon name={glyphOf(r.emoji)} />{r.name}</span> : <span className="tag">{t('Rest')}</span>}
            <Icon name="chevronRight" className="chev" /></div>
        })}
      </div>
    </div><div>
      <div className="row between" style={{ marginTop: 22, marginBottom: 10 }}>
        <h4 className="sec" style={{ margin: 0 }}>{t('Routines')}</h4>
        <Button size="sm" variant="tinted" icon="plus" onClick={addRoutine}>{t('New')}</Button>
      </div>
      {S.routines.length ? <div className="list">{S.routines.map(r => <div key={r.id} className="item" {...tappable(() => nav('/plan/r/' + r.id))}>
        <span className="lrow-i"><Icon name={glyphOf(r.emoji)} /></span>
        {/* assignedBy is stamped by the server on a routine a personal trainer wrote. The tag is
            the only mark it leaves on the student's side — the routine stays fully editable. */}
        <div className="grow"><div className="tt">{r.name}{r.assignedBy && <span className="tag acc nocap" style={{ marginLeft: 6 }}>PT</span>}</div><div className="ss">{exCount(r.ex.length)}</div></div>
        <Icon name="chevronRight" className="chev" /></div>)}</div> : <>
        <div className="empty"><div className="ico"><Icon name="clipboard" /></div>{t('No routines yet.')}<br />{t('Create one or load the starter plan.')}</div>
        <Button icon="sparkles" onClick={loadStarterPlan}>{t('Load starter plan (Push / Pull / Legs)')}</Button>
      </>}
    </div></div>
  </>
}
