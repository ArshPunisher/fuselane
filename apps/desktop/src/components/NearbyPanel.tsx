import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChatCircleText,
  Check,
  Copy,
  Eye,
  FolderOpen,
  QrCode,
  ShieldCheck,
  X,
} from '@phosphor-icons/react'
import { useApp } from '../lib/store'
import { bytes } from '../lib/format'
import { mark, t, tb, tn, tr } from '../lib/i18n'
import { groupTransfers } from '../lib/nearbyGroups'
import { collapseGroups, isPhoneId, peerIds, peerOf, same, unread } from '../lib/nearbyPeers'
import type { DeviceView, NearbyRequest, PhoneView, SyncView, TrustedDevice } from '../lib/types'
import { copyText } from './NearbyActivity'
import { NearbyPeer } from './NearbyPeer'
import { Radar } from './NearbyRadar'
import { deviceSub, DeviceIcon, Ring, shortDate, useSecondsLeft } from './nearbyShared'
import { Tiles } from './NearbyTiles'

/** "Everyone, 10 min" as a ring draining around the eye (motion 6). */
function Visibility({ seconds }: { seconds: number | null }) {
  const act = useApp((s) => s.act)
  const left = useSecondsLeft(seconds)
  const everyone = seconds !== null
  return (
    <button
      type="button"
      className="vis"
      aria-pressed={everyone}
      aria-label={t('Everyone can see this computer for 10 minutes')}
      title={everyone ? t('Show only to devices you trust') : t('Show to everyone for 10 minutes')}
      onClick={() => act((b) => b.nearbySetEveryone(!everyone))}
    >
      <span className="vis-ic" aria-hidden>
        {everyone && <Ring value={left === null ? null : left / 600} size={22} stroke={2} />}
        {everyone ? <Eye size={14} /> : <ShieldCheck size={16} />}
      </span>
      <span className="vis-word">{everyone ? t('Everyone') : t('Trusted only')}</span>
      {everyone && left !== null && (
        <span className="num">
          {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
        </span>
      )}
    </button>
  )
}

/** What sits at the end of the Send page's header while Nearby is open. */
export function NearbyActions() {
  const nearby = useApp((s) => s.nearby)
  const shown = useApp((s) => s.nearbyPanel)
  const setPanel = useApp((s) => s.setNearbyPanel)
  const seen = useApp((s) => s.nearbySeen)
  if (!nearby) return null
  const ids = peerIds(nearby)
  const fresh = ids.reduce((n, id) => n + unread(nearby.transfers, id, seen), 0)
  return (
    <div className="page-head-end">
      {!shown && ids.length > 0 && (
        <button type="button" className="vis" onClick={() => setPanel(true)}>
          <span className="vis-ic" aria-hidden>
            <ChatCircleText size={16} />
          </span>
          <span className="vis-word">{t('Chat')}</span>
          {fresh > 0 && <span className="peer-n num">{fresh}</span>}
        </button>
      )}
      <ConnectPhone phone={nearby.phone} />
      <Visibility seconds={nearby.everyoneFor} />
    </div>
  )
}

const SYNC_WORD = {
  'up-to-date': mark('Up to date'),
  sending: mark('Sending changes'),
  waiting: mark('Waiting'),
  problem: mark('Problem'),
} as const

/** "Up to date, 128 files", "Sending changes, 3 to go", "Waiting". */
function syncWord(s: SyncView): string {
  if (s.state === 'sending' && s.pending) return t('Sending changes, {n} to go', { n: s.pending })
  if (s.state === 'up-to-date') return tn(s.files, 'Up to date, {n} file', 'Up to date, {n} files')
  return t(SYNC_WORD[s.state])
}

/**
 * Folders kept in sync with your own trusted computers (B10.3): new and
 * changed files go across whenever both are on the network. One way, and
 * nothing is deleted on the other side.
 */
export function SyncCard({ syncs, trusted }: { syncs: SyncView[]; trusted: TrustedDevice[] }) {
  const act = useApp((s) => s.act)
  const backend = useApp((s) => s.backend)
  const [to, setTo] = useState('')
  if (!trusted.length && !syncs.length) return null
  const target = trusted.find((d) => d.fingerprint === to) ?? trusted[0]
  return (
    <section className="sync-card" aria-labelledby="sync-title">
      <h2 className="group" id="sync-title">
        {t('Folders kept in sync')}
      </h2>
      {syncs.length > 0 && (
        <ul className="sync-list">
          {syncs.map((s) => (
            <li key={s.id} data-state={s.state}>
              <span className="sync-text">
                <span className="sync-name" translate="no" title={s.folder}>
                  {s.name} → {s.device}
                </span>
                <span className="muted">
                  {syncWord(s)}
                  {s.note ? `. ${tb(s.note)}` : ''}
                </span>
              </span>
              <button
                className="icon-btn"
                aria-label={t('Stop syncing {name}', { name: s.name })}
                onClick={() => void act((b) => b.nearbySyncRemove(s.id))}
              >
                <X size={16} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {trusted.length > 0 && (
        <div className="text-card-row">
          <select
            aria-label={t('Keep in sync with')}
            value={target?.fingerprint ?? ''}
            onChange={(e) => setTo(e.target.value)}
          >
            {trusted.map((d) => (
              <option key={d.fingerprint} value={d.fingerprint} translate="no">
                {d.alias}
              </option>
            ))}
          </select>
          <button
            className="btn"
            onClick={async () => {
              if (!backend || !target) return
              const folder = await backend.pickFolder()
              if (folder) void act((b) => b.nearbySyncAdd(folder, target.fingerprint))
            }}
          >
            <FolderOpen size={16} aria-hidden /> {t('Add a folder')}
          </button>
        </div>
      )}
      <p className="muted sync-help">
        {t(
          "New and changed files go to that computer's downloads folder whenever both are on this network. Nothing is deleted there.",
        )}
      </p>
    </section>
  )
}

/**
 * A phone without an app: a short button; its code pops up under it (B8.12) and
 * goes away with a click anywhere else. Sharing goes on until Stop.
 */
function ConnectPhone({ phone }: { phone: PhoneView | null }) {
  const act = useApp((s) => s.act)
  const showPeer = useApp((s) => s.setNearbyOpen)
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      button.current?.focus()
    }
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  // A phone scanned it: the code has done its job, and that phone's chat opens.
  const here = useMemo(
    () => phone?.phones.filter((p) => p.left === null).map((p) => p.id) ?? [],
    [phone],
  )
  const before = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!open) {
      before.current = null
      return
    }
    const had = before.current
    before.current = new Set([...(had ?? []), ...here])
    const came = had && here.find((id) => !had.has(id))
    if (!came) return
    setOpen(false)
    showPeer(came, 'chat')
  }, [open, here, showPeer])
  const toggle = async () => {
    if (open) return setOpen(false)
    if (phone || (await act((b) => b.nearbyPhone(true)))) setOpen(true)
  }
  return (
    <div className="connect" ref={box}>
      <button
        ref={button}
        type="button"
        className="vis"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('Connect phone')}
        onClick={() => void toggle()}
      >
        <span className="vis-ic" aria-hidden>
          <QrCode size={16} />
        </span>
        <span className="vis-word">{t('Connect phone')}</span>
      </button>
      {open && phone && (
        <div className="scan" role="dialog" aria-label={t('Scan with a phone')}>
          {/* The SVG is made by the app from the link; nothing from outside goes in here. */}
          <span
            className="qr"
            role="img"
            aria-label={t("Code to scan with the phone's camera")}
            dangerouslySetInnerHTML={{ __html: phone.qr }}
          />
          <h2>{t('Scan with a phone')}</h2>
          <p className="scan-url">
            <span className="num" translate="no">
              {phone.url.replace(/^http:\/\//, '')}
            </span>
            <button
              className="icon-btn"
              aria-label={copied ? t('Copied') : t('Copy the link')}
              onClick={() => void copyText(phone.url, setCopied)}
            >
              {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
            </button>
          </p>
          <button
            className="btn scan-btn"
            onClick={() => {
              setOpen(false)
              button.current?.focus()
              void act((b) => b.nearbyPhone(false))
            }}
          >
            {t('Stop')}
          </button>
        </div>
      )}
    </div>
  )
}

/** Trusted devices, also the ones that aren't here now. */
function TrustedList({ trusted }: { trusted: TrustedDevice[] }) {
  const act = useApp((s) => s.act)
  return (
    <ul className="trusted">
      {trusted.map((d) => (
        <li key={d.fingerprint}>
          <ShieldCheck size={18} aria-hidden />
          <span>
            <span className="device-name" translate="no">
              {d.alias}
            </span>
            <br />
            <span className="muted">
              {t('Since {date}. Sends without asking.', { date: shortDate(d.since) })}
            </span>
          </span>
          <button
            className="btn btn-ghost btn-sm"
            aria-label={t('Forget {name}', { name: d.alias })}
            onClick={() => act((b) => b.nearbyForget(d.fingerprint))}
          >
            {t('Forget')}
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Files dragged over the window light up the device under the pointer and go there on drop. */
function useDropOnDevice(): string | null {
  const backend = useApp((s) => s.backend)
  const act = useApp((s) => s.act)
  const [over, setOver] = useState<string | null>(null)
  const paths = useRef<string[]>([])
  useEffect(() => {
    if (!backend) return
    const under = (x: number, y: number) =>
      (document.elementFromPoint(x, y)?.closest('[data-device]') as HTMLElement | null)?.dataset
        .device || null
    return backend.onFileDrop((e) => {
      if (e.type === 'leave') {
        setOver(null)
        return
      }
      if (e.paths.length) paths.current = e.paths
      const fp = under(e.x, e.y)
      if (e.type === 'over') setOver(fp)
      else {
        setOver(null)
        if (fp && paths.current.length) {
          const files = paths.current
          void act((b) => (isPhoneId(fp) ? b.nearbyPhoneSend(fp, files) : b.nearbySend(fp, files)))
        }
        paths.current = []
      }
    })
  }, [backend, act])
  return over
}

/** Rows shown in Recent before "Show more". */
const RECENT = 40

export function NearbyPanel() {
  const nearby = useApp((s) => s.nearby)
  const backend = useApp((s) => s.backend)
  const act = useApp((s) => s.act)
  const open = useApp((s) => s.nearbyOpen)
  const panel = useApp((s) => s.nearbyPanel)
  const [shown, setShown] = useState(RECENT)
  // Nearby starts the first time the Send page is shown (NEARBY.md). Each
  // later visit asks who's around again (and listens on the networks there are
  // now), so a computer that came along since shows without a restart.
  useEffect(() => {
    if (backend) void act((b) => b.nearbyStart())
  }, [backend, act])
  const over = useDropOnDevice()
  const transfers = useMemo(() => nearby?.transfers ?? [], [nearby?.transfers])
  const rows = useMemo(
    () =>
      groupTransfers(
        collapseGroups(
          // Texts are in their device's chat. One whose sender couldn't be checked
          // has no chat to be in, so it stays here.
          transfers.filter((x) => x.text === null || x.peer === null),
          t('All phones'),
        ),
      ),
    [transfers],
  )
  // A computer that drops off for a moment keeps its chat, read-only.
  const known = useRef(new Map<string, DeviceView>())
  for (const d of nearby?.devices ?? []) known.current.set(d.fingerprint.toLowerCase(), d)
  if (!nearby)
    return <div className="sk sk-line" aria-busy="true" aria-label={t('Looking for devices')} />
  const ids = peerIds(nearby)
  const of = (id: string) =>
    peerOf(nearby, id, t('All phones'), known.current.get(id.toLowerCase()) ?? null)
  // The one picked; else the first there is.
  const picked = (open && of(open)) || (ids[0] ? of(ids[0]) : null)
  return (
    <div className="nearby" data-panel={(panel && picked !== null) || undefined}>
      <div className="nearby-stage">
        {nearby.problem && (
          <p className="field-help warn" role="status">
            {tb(nearby.problem)}
          </p>
        )}
        <section aria-label={t('On this network')} className="nearby-devices">
          <Radar view={nearby} over={over} picked={panel ? (picked?.id ?? null) : null} />
        </section>
        <section className="nearby-recent" aria-labelledby="near-recent">
          <h2 className="group" id="near-recent">
            {t('Activity')}
          </h2>
          {rows.length === 0 ? (
            <p className="muted activity-empty">{t('Nothing sent or received yet.')}</p>
          ) : (
            <>
              <Tiles rows={rows.slice(0, shown)} />
              {rows.length > shown && (
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => setShown((n) => n + RECENT)}
                >
                  {t('Show more')}
                </button>
              )}
            </>
          )}
          {(nearby.trusted.length > 0 || nearby.syncs.length > 0) && (
            <details className="nearby-more">
              <summary>{t('Trusted devices and folders')}</summary>
              {nearby.trusted.length > 0 && <TrustedList trusted={nearby.trusted} />}
              <SyncCard syncs={nearby.syncs} trusted={nearby.trusted} />
            </details>
          )}
        </section>
      </div>
      {panel && picked && (
        <div className="nearby-side">
          <NearbyPeer
            p={picked}
            view={nearby}
            others={ids
              .map(of)
              .filter((x) => x !== null)
              .concat(ids.some((id) => same(id, picked.id)) ? [] : [picked])}
          />
        </div>
      )}
    </div>
  )
}

/** Someone asks to send files here. Shown on any page; waits for an answer. */
export function NearbyRequestDialog() {
  const req = useApp((s) => s.nearby?.request ?? null)
  const act = useApp((s) => s.act)
  const ref = useRef<HTMLDialogElement>(null)
  const [trust, setTrust] = useState(false)
  const [shown, setShown] = useState<NearbyRequest | null>(null)
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (req && !d.open) {
      setTrust(false)
      setShown(req)
      d.showModal()
      d.querySelector<HTMLButtonElement>('[data-decline]')?.focus()
    }
    if (!req && d.open) d.close()
  }, [req])
  const r = req ?? shown
  const answer = (accept: boolean) => {
    if (!r) return
    void act((b) => b.nearbyAnswer(r.id, accept, accept && trust))
  }
  return (
    <dialog
      ref={ref}
      className="dialog request-dialog"
      aria-labelledby="nr-title"
      onCancel={(e) => {
        e.preventDefault()
        answer(false)
      }}
    >
      {r && (
        <form onSubmit={(e) => e.preventDefault()}>
          <header className="dialog-head">
            <div className="req-head">
              <span className="device-tile">
                <DeviceIcon kind={r.kind} model={r.model} />
              </span>
              <div>
                <h2 id="nr-title">
                  {r.text !== null
                    ? tr('{name} wants to send you text', {
                        name: <span translate="no">{r.alias}</span>,
                      })
                    : r.files.length === 1
                      ? tr('{name} wants to send you a file', {
                          name: <span translate="no">{r.alias}</span>,
                        })
                      : tr('{name} wants to send you {n} files', {
                          name: <span translate="no">{r.alias}</span>,
                          n: r.files.length,
                        })}
                </h2>
                <p className="muted">
                  {deviceSub({
                    model: r.model,
                    fuselane: /^Fuselane/.test(r.model ?? ''),
                    kind: r.kind,
                  })}
                </p>
              </div>
            </div>
          </header>
          {r.text !== null ? (
            <pre className="req-text" translate="no">
              {r.text}
            </pre>
          ) : (
            <div className="file-summary">
              <span aria-hidden>
                <FolderOpen size={18} />
              </span>
              <span>
                {r.files.length === 1 ? (
                  <b translate="no">{r.files[0]}</b>
                ) : (
                  <b>{tn(r.files.length, '{n} file', '{n} files')}</b>
                )}
                <span className="muted">
                  {tr('{size}, saves to your downloads folder', {
                    size: <span className="num">{bytes(r.total)}</span>,
                  })}
                </span>
              </span>
            </div>
          )}
          <label className="check">
            <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} />
            <span>
              {tr(
                'Trust {name}. Its files arrive without asking next time, and its text goes straight to your clipboard.',
                { name: <span translate="no">{r.alias}</span> },
              )}
            </span>
          </label>
          <footer className="dialog-foot">
            <button
              type="button"
              className="btn btn-ghost"
              data-decline
              onClick={() => answer(false)}
            >
              {t('Decline')}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => answer(true)}>
              {t('Accept')}
            </button>
          </footer>
        </form>
      )}
    </dialog>
  )
}
