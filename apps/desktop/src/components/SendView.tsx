import { useApp } from '../lib/store'
import { mark, t } from '../lib/i18n'
import { LinkActions, LinkPanel } from './LinkPanel'
import { NearbyActions, NearbyPanel } from './NearbyPanel'

export function SendView() {
  const tab = useApp((s) => s.sendTab)
  const setTab = useApp((s) => s.setSendTab)
  const tabs: ['nearby' | 'link', string][] = [
    ['nearby', mark('Nearby')],
    ['link', mark('Link')],
  ]
  return (
    <div className="page send-page">
      <div className="page-head with-tabs">
        <h1>{t('Send')}</h1>
        <div
          className="segmented"
          role="radiogroup"
          aria-label={t('How to send')}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              e.preventDefault()
              const next = tab === 'nearby' ? 'link' : 'nearby'
              setTab(next)
              e.currentTarget.querySelector<HTMLButtonElement>(`[data-id="${next}"]`)?.focus()
            }
          }}
        >
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="radio"
              data-id={id}
              aria-checked={tab === id}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
            >
              {t(label)}
            </button>
          ))}
        </div>
        {tab === 'nearby' ? <NearbyActions /> : <LinkActions />}
      </div>
      {tab === 'nearby' ? <NearbyPanel /> : <LinkPanel />}
    </div>
  )
}
