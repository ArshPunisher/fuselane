import { useEffect, useState } from 'react'
import { CheckCircle, SquaresFour, X } from '@phosphor-icons/react'
import { useApp } from '../lib/store'
import { t } from '../lib/i18n'

/**
 * The AppImage on Linux isn't in the apps menu until someone puts it there: offered
 * until it's added or turned down (app_menu.rs). Every other install never sees this.
 */
export function AppMenuBanner() {
  const backend = useApp((s) => s.backend)
  const act = useApp((s) => s.act)
  const [state, setState] = useState<'hidden' | 'offer' | 'adding' | 'added'>('hidden')
  useEffect(() => {
    void backend
      ?.appMenuOffered()
      .then((offered) => setState(offered ? 'offer' : 'hidden'))
      .catch(() => {})
  }, [backend])
  if (state === 'hidden') return null
  const added = state === 'added'
  const add = async () => {
    setState('adding')
    // On a failure the toast says why, and the offer stays for another try.
    setState((await act((b) => b.appMenuAdd())) ? 'added' : 'offer')
  }
  const close = () => {
    setState('hidden')
    if (!added) void act((b) => b.appMenuDismiss())
  }
  return (
    <div className={added ? 'update-banner updated' : 'update-banner'}>
      {added ? (
        <CheckCircle size={18} weight="fill" aria-hidden className="ic-success" />
      ) : (
        <SquaresFour size={18} aria-hidden className="ic-fuse" />
      )}
      <p role="status">
        {added
          ? t(
              'Fuselane is in your apps menu. Open it from there next time; you can delete the file you downloaded.',
            )
          : t('Add Fuselane to your apps menu, so you can open it like any other app?')}
      </p>
      {!added && (
        <button
          className="btn btn-primary"
          disabled={state === 'adding'}
          onClick={() => void add()}
        >
          {state === 'adding' ? t('Adding…') : t('Add to apps')}
        </button>
      )}
      <button
        className="icon-btn"
        aria-label={t('Dismiss')}
        disabled={state === 'adding'}
        onClick={close}
      >
        <X size={16} aria-hidden />
      </button>
    </div>
  )
}
