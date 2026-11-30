import { useEffect, useState } from 'react'
import { ArrowSquareOut, DownloadSimple, DeviceMobile } from '@phosphor-icons/react'
import { useApp } from '../lib/store'
import { toUiError } from '../lib/backend'
import type { TetherKitView, UiError } from '../lib/types'
import { bytes } from '../lib/format'
import { TETHERKIT_LICENCE, TETHERKIT_VERSION } from '../lib/licences'
import { t, tr } from '../lib/i18n'

/**
 * Android over USB on a Mac (B10.4c, ADR 0014). macOS has no driver for the
 * USB tethering most Android phones use; Fuselane fetches TetherKit, a free
 * open-source one, on request and opens it. Nothing shows off a Mac.
 */
export function TetherKitSetup({ compact = false }: { compact?: boolean }) {
  const backend = useApp((s) => s.backend)
  const [view, setView] = useState<TetherKitView | null>(null)
  const [error, setError] = useState<UiError | null>(null)
  const [working, setWorking] = useState(false)

  useEffect(() => {
    if (!backend) return
    void backend
      .tetherKitState()
      .then(setView)
      .catch(() => {})
  }, [backend])

  // While it downloads, the bar follows the bytes; also when it was started
  // before this page was opened (again).
  const going = working || !!view?.busy
  useEffect(() => {
    if (!backend || !going) return
    const timer = setInterval(() => {
      void backend
        .tetherKitState()
        .then(setView)
        .catch(() => {})
    }, 250)
    return () => clearInterval(timer)
  }, [backend, going])

  if (!view || view.support === 'not-mac') return null

  const setUp = async () => {
    if (!backend) return
    setError(null)
    setWorking(true)
    try {
      setView(await backend.tetherKitSetup())
    } catch (e) {
      setError(toUiError(e))
      setView(await backend.tetherKitState().catch(() => view))
    } finally {
      setWorking(false)
    }
  }
  const open = async () => {
    if (!backend) return
    setError(null)
    try {
      await backend.tetherKitOpen()
    } catch (e) {
      setError(toUiError(e))
    }
  }

  if (view.support !== 'yes')
    return (
      <p className="tk-text" data-testid="tetherkit-no-build">
        {t(
          "Android phones need a driver on a Mac. TetherKit, the free one Fuselane can set up, needs a Mac with Apple silicon and macOS 14 or later, so it can't run here. An iPhone works over USB without it.",
        )}
      </p>
    )

  const pct = view.total > 0 ? Math.min(1, view.done / view.total) : 0
  return (
    <div className={compact ? 'tk tk-compact' : 'tk'} data-testid="tetherkit">
      {!compact && (
        <h2 className="tk-title">
          <DeviceMobile size={18} aria-hidden /> {t('Android phone over USB')}
        </h2>
      )}
      {view.installed ? (
        <>
          <p className="tk-text">
            {view.theirs
              ? t('TetherKit is installed on this Mac. Fuselane uses your copy.')
              : t('TetherKit is set up.')}
          </p>
          <ol className="tk-steps">
            <li>{t('On the phone, turn on USB tethering.')}</li>
            <li>
              {t(
                'The first time, TetherKit asks for your Mac password to add its helper. Fuselane never sees it.',
              )}
            </li>
            <li>{t('In TetherKit, pick the phone, press Connect, then Apply.')}</li>
            <li>{t('The phone joins Fuselane by itself.')}</li>
          </ol>
          <div className="tk-actions">
            <button type="button" className="btn" onClick={() => void open()}>
              <ArrowSquareOut size={16} aria-hidden /> {t('Open TetherKit')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="tk-text">
            {tr(
              "macOS can't use most Android phones' USB tethering by itself. Fuselane can set up {name}, a free open-source driver by XiaoMiku01 (about 2 MB). It asks for your Mac password once to add its helper.",
              { name: <b translate="no">TetherKit</b> },
            )}
          </p>
          {view.busy || working ? (
            <div className="tk-progress">
              <p className="tk-text">
                <span role="status">{t('Getting TetherKit…')}</span>{' '}
                <span className="muted num">
                  {view.total > 0
                    ? t('{done} of {total}', { done: bytes(view.done), total: bytes(view.total) })
                    : ''}
                </span>
              </p>
              <div
                className="setup-bar"
                role="progressbar"
                aria-label={t('TetherKit download')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(pct * 100)}
              >
                <span style={{ transform: `scaleX(${pct})` }} />
              </div>
            </div>
          ) : (
            <div className="tk-actions">
              <button
                type="button"
                // In the welcome, Next stays the one primary action.
                className={compact ? 'btn' : 'btn btn-primary'}
                onClick={() => void setUp()}
              >
                <DownloadSimple size={16} aria-hidden />{' '}
                {error ? t('Try again') : t('Set up Android over USB')}
              </button>
            </div>
          )}
        </>
      )}
      {error && (
        <p className="field-error" role="alert">
          {[error.message, error.hint].filter(Boolean).join(' ')}
        </p>
      )}
      <TetherKitLicence />
    </div>
  )
}

/** TetherKit's licence, in full, with its project page. */
export function TetherKitLicence() {
  const act = useApp((s) => s.act)
  return (
    <details className="tk-licence">
      <summary>{t("TetherKit's licence (MIT)")}</summary>
      <p className="muted">
        {tr(
          'TetherKit {version} is made by XiaoMiku01 and the TetherKit contributors. It is a separate program, not part of Fuselane, and comes from its own project without any warranty.',
          { version: <span className="num">{TETHERKIT_VERSION}</span> },
        )}{' '}
        <button
          type="button"
          className="link-btn"
          onClick={() => void act((b) => b.openHelperProject('tetherkit'))}
        >
          {t('Project page')}
        </button>
      </p>
      <pre className="tk-licence-text" translate="no" tabIndex={0}>
        {TETHERKIT_LICENCE}
      </pre>
    </details>
  )
}
