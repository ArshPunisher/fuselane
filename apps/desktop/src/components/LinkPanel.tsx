import { useEffect, useId, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowSquareOut,
  CheckCircle,
  Copy,
  FolderOpen,
  Info,
  PaperPlaneTilt,
  WarningCircle,
  X,
} from '@phosphor-icons/react'
import { useApp } from '../lib/store'
import { toUiError } from '../lib/backend'
import { viewable } from '../lib/fileKinds'
import { bytes } from '../lib/format'
import type { ReceiveView, ShareView, UiError } from '../lib/types'
import { t, tb, tn } from '../lib/i18n'
import { FilePic } from './NearbyTiles'

function shareStatus(s: ShareView): string {
  switch (s.state) {
    case 'preparing':
      return t('Preparing… {pct}%', { pct: Math.floor(s.prepared * 100) })
    case 'sharing': {
      const who =
        s.peers === 0
          ? t('Waiting for the receiver')
          : tn(s.peers, '1 receiver connected', '{n} receivers connected')
      return s.sent > 0 ? t('{who} · {size} sent', { who, size: bytes(s.sent) }) : who
    }
    case 'sent':
      return t('Sent in full. Sharing stopped')
    case 'changed':
      return t('File changed')
    case 'failed':
      return t("Couldn't share")
  }
}

function CopyLink({ link, name }: { link: string; name: string }) {
  const [copied, setCopied] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      // No clipboard access: select it so Cmd/Ctrl+C works.
      field.current?.select()
    }
  }
  return (
    <div className="send-link">
      <input
        ref={field}
        readOnly
        value={link}
        aria-label={t('Link for {name}', { name })}
        onFocus={(e) => e.currentTarget.select()}
        spellCheck={false}
      />
      <button type="button" className="btn btn-primary" onClick={copy}>
        {copied ? (
          <CheckCircle size={16} aria-hidden weight="fill" />
        ) : (
          <Copy size={16} aria-hidden />
        )}
        {copied ? t('Copied') : t('Copy link')}
      </button>
    </div>
  )
}

/** How far it is: preparing, or the first full copy. */
function sharePct(s: ShareView): number {
  return s.state === 'preparing' ? s.prepared : s.size ? Math.min(1, s.sent / s.size) : 0
}

function ShareRow({ s }: { s: ShareView }) {
  const act = useApp((st) => st.act)
  return (
    <li className="send-item" data-state={s.state}>
      <FilePic id={s.id} name={s.name} out ready={s.state === 'sharing'} />
      <div className="send-item-in">
        <div className="send-item-head">
          <div className="send-item-text">
            <p className="send-name" title={s.name} translate="no">
              {s.name}
            </p>
            <p className="send-meta">
              <span className="num">{bytes(s.size)}</span>
              <span aria-hidden> · </span>
              <span className="send-state" aria-live="polite">
                {shareStatus(s)}
              </span>
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void act((b) => b.stopSend(s.id))}
            aria-label={t('Stop sending {name}', { name: s.name })}
          >
            {s.state === 'sharing'
              ? t('Stop')
              : s.state === 'preparing'
                ? t('Cancel')
                : t('Remove')}
          </button>
        </div>
        {(s.state === 'preparing' || (s.state === 'sharing' && s.peers > 0)) && (
          <div
            className="bar"
            data-status="running"
            role="progressbar"
            aria-label={t(s.state === 'preparing' ? 'Preparing {name}' : 'Sending {name}', {
              name: s.name,
            })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.floor(sharePct(s) * 100)}
          >
            <div className="bar-fill" style={{ width: `${sharePct(s) * 100}%` }} />
          </div>
        )}
        {s.link && <CopyLink link={s.link} name={s.name} />}
        {s.state === 'sharing' && (
          <label className="send-once">
            <input
              type="checkbox"
              checked={s.once}
              onChange={(e) => void act((b) => b.sendOnce(s.id, e.target.checked))}
            />
            {t('Stop sharing after one full copy is sent')}
          </label>
        )}
        {s.error && (
          <p className="send-error">
            <WarningCircle size={14} aria-hidden weight="fill" /> {tb(s.error)}
          </p>
        )}
      </div>
    </li>
  )
}

function receiveStatus(r: ReceiveView): string {
  switch (r.state) {
    case 'finding':
      return t('Looking for the sender…')
    case 'receiving':
      return r.size
        ? t('{done} of {total}', { done: bytes(r.done), total: bytes(r.size) })
        : t('Receiving…')
    case 'checking':
      return t('Checking it arrived whole…')
    case 'done':
      return t('Arrived and checked')
    case 'failed':
      return t("Didn't arrive")
  }
}

function ReceiveRow({ r }: { r: ReceiveView }) {
  const act = useApp((st) => st.act)
  const pct = r.size ? Math.min(100, (r.done / r.size) * 100) : 0
  const ended = r.state === 'done' || r.state === 'failed'
  return (
    <li className="send-item" data-state={r.state}>
      <FilePic id={r.id} name={r.name} out={false} ready={r.state === 'done'} />
      <div className="send-item-in">
        <div className="send-item-head">
          <div className="send-item-text">
            <p className="send-name" title={r.name} translate="no">
              {r.name}
            </p>
            <p className="send-meta">
              <span className="send-state" aria-live="polite">
                {receiveStatus(r)}
              </span>
            </p>
          </div>
          {r.state === 'done' && viewable(r.name) && (
            <button
              type="button"
              className="tile-btn tile-view"
              aria-label={t('View {name}', { name: r.name })}
              onClick={() => void act((b) => b.viewReceived(r.id))}
            >
              <ArrowSquareOut size={14} aria-hidden /> {t('View')}
            </button>
          )}
          {r.state === 'done' && (
            <button
              type="button"
              className="icon-btn"
              aria-label={t('Show {name} in its folder', { name: r.name })}
              title={t('Show')}
              onClick={() => void act((b) => b.revealReceived(r.id))}
            >
              <FolderOpen size={16} aria-hidden />
            </button>
          )}
          {ended && (
            <button
              type="button"
              className="icon-btn"
              aria-label={t('Remove {name} from the list', { name: r.name })}
              onClick={() => void act((b) => b.dismissReceive(r.id))}
            >
              <X size={16} aria-hidden />
            </button>
          )}
        </div>
        {(r.state === 'receiving' || r.state === 'checking' || r.state === 'finding') && (
          <div
            className="bar"
            data-status="running"
            data-indeterminate={r.state === 'finding' ? '' : undefined}
            role="progressbar"
            aria-label={t('Receiving {name}', { name: r.name })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={r.state === 'finding' ? undefined : Math.floor(pct)}
          >
            <div
              className="bar-fill"
              style={{ width: r.state === 'finding' ? '30%' : `${pct}%` }}
            />
          </div>
        )}
        {r.error && (
          <p className="send-error">
            <WarningCircle size={14} aria-hidden weight="fill" /> {tb(r.error)}
          </p>
        )}
      </div>
    </li>
  )
}

function ReceiveForm() {
  const backend = useApp((s) => s.backend)
  const draft = useApp((s) => s.receiveDraft)
  const [link, setLink] = useState(draft)
  const [error, setError] = useState<UiError | null>(null)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const id = useId()

  // A link pasted or dropped elsewhere lands here.
  useEffect(() => {
    if (!draft) return
    setLink(draft)
    setError(null)
    useApp.setState({ receiveDraft: '' })
    input.current?.focus()
  }, [draft])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!backend) return
    const text = link.trim()
    if (!text) {
      setError({ code: 'empty', message: t('Paste the link someone sent you.'), hint: null })
      input.current?.focus()
      return
    }
    setBusy(true)
    try {
      await backend.receiveLink(text, null)
      // Something else may have been typed while it opened.
      setLink((now) => (now.trim() === text ? '' : now))
      setError(null)
    } catch (err) {
      // Another link typed meanwhile keeps its place, without this one's error.
      if (input.current?.value.trim() === text) {
        setError(toUiError(err))
        input.current.focus()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="field send-receive" onSubmit={submit} noValidate>
      <label htmlFor={id} className="sr-only">
        {t('Link someone sent you')}
      </label>
      <div className="field-row">
        <input
          ref={input}
          id={id}
          name="link"
          value={link}
          onChange={(e) => {
            setLink(e.target.value)
            setError(null)
          }}
          placeholder={t('Paste a link someone sent you')}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        <button type="submit" className="btn btn-primary" disabled={busy}>
          <ArrowDown size={16} aria-hidden weight="bold" />
          {busy ? t('Opening…') : t('Receive')}
        </button>
      </div>
      {error && (
        <p className="field-error" id={`${id}-error`} role="alert">
          {error.message}
          {error.hint ? ` ${error.hint}` : ''}
        </p>
      )}
    </form>
  )
}

/** How it works, behind an (i) at the end of the page's header. */
export function LinkActions() {
  const ref = useRef<HTMLDialogElement>(null)
  return (
    <div className="page-head-end">
      <button
        type="button"
        className="icon-btn"
        aria-label={t('How links work')}
        onClick={() => ref.current?.showModal()}
      >
        <Info size={18} aria-hidden />
      </button>
      <dialog ref={ref} className="dialog" aria-labelledby="link-info">
        <form method="dialog">
          <header className="dialog-head">
            <h2 id="link-info">{t('How links work')}</h2>
          </header>
          <div className="dialog-text link-info">
            <p>
              {t(
                'Send a file of any size straight from this computer. No upload, no account, no size limit: the receiver gets it directly from you, encrypted, and only the link can open it.',
              )}
            </p>
            <p>
              {t(
                "Keep Fuselane open until it arrives. On the same network it connects straight away; across the internet your router needs UPnP on. The key is only in the link, so share it the way you'd share a password.",
              )}
            </p>
            <p>
              {t(
                'What you receive is saved to your download folder and checked against what the sender shared.',
              )}
            </p>
          </div>
          <footer className="dialog-foot">
            <button className="btn btn-primary">{t('Done')}</button>
          </footer>
        </form>
      </dialog>
    </div>
  )
}

/** Files dropped anywhere on the page are shared, one link each. */
function useDropToShare(): boolean {
  const backend = useApp((s) => s.backend)
  const act = useApp((s) => s.act)
  const [over, setOver] = useState(false)
  const paths = useRef<string[]>([])
  useEffect(() => {
    if (!backend) return
    return backend.onFileDrop((e) => {
      if (e.type === 'leave') {
        setOver(false)
        return
      }
      if (e.paths.length) paths.current = e.paths
      if (e.type === 'over') {
        setOver(true)
        return
      }
      setOver(false)
      // A .torrent starts a download wherever it's dropped (App.tsx).
      const files = paths.current.filter((p) => !/\.torrent$/i.test(p))
      paths.current = []
      void (async () => {
        for (const f of files) await act((b) => b.sendFile(f))
      })()
    })
  }, [backend, act])
  return over
}

/** Send by link: one bar to share a file or open a link, and every file below it. */
export function LinkPanel() {
  const shares = useApp((s) => s.shares)
  const receives = useApp((s) => s.receives)
  const act = useApp((s) => s.act)
  const over = useDropToShare()
  const choose = () =>
    act(async (b) => {
      const path = await b.pickSendFile()
      if (path) await b.sendFile(path)
    })
  return (
    <div className="link">
      <div className="link-bar" data-over={over || undefined}>
        <button type="button" className="send-drop" onClick={() => void choose()}>
          <span className="send-drop-orb" aria-hidden>
            <PaperPlaneTilt size={22} />
          </span>
          <span className="send-drop-text">
            <span className="send-drop-title">{t('Choose or drop a file')}</span>
            <span className="muted">{t('You get a link to give')}</span>
          </span>
        </button>
        <ReceiveForm />
      </div>
      {shares.length === 0 && receives.length === 0 ? (
        <p className="peer-none muted link-none">
          <PaperPlaneTilt size={30} aria-hidden />
          {t('Nothing sent or received yet.')}
        </p>
      ) : (
        <div className="link-files">
          {shares.length > 0 && (
            <ul className="send-list" role="list" aria-label={t("Files you're sending")}>
              {shares.map((s) => (
                <ShareRow key={s.id} s={s} />
              ))}
            </ul>
          )}
          {receives.length > 0 && (
            <ul className="send-list" role="list" aria-label={t("Files you're receiving")}>
              {receives.map((r) => (
                <ReceiveRow key={r.id} r={r} />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
