import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowClockwise,
  Check,
  ChatCircleText,
  Clock,
  Copy,
  Info,
  PaperPlaneTilt,
  UsersThree,
  WifiSlash,
  X,
} from '@phosphor-icons/react'
import { useApp } from '../lib/store'
import { intlLocale, t, tb, tr } from '../lib/i18n'
import { groupTransfers } from '../lib/nearbyGroups'
import { newest, rowsOf, same, seenKey, unread, unreadOn, type Peer } from '../lib/nearbyPeers'
import type { NearbyTransfer, NearbyView } from '../lib/types'
import { copyText } from './NearbyActivity'
import { Tiles } from './NearbyTiles'
import { DeviceIcon, deviceSub, PhoneIcon, shortDate } from './nearbyShared'

/** The largest text that goes this way, in bytes (proto::MAX_TEXT). */
const MAX_TEXT = 64 * 1024

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' })

/** "Left 3 min ago", "Not on the network now", "Mac"… */
function peerSub(p: Peer): string {
  if (p.type === 'all') return t('{n} connected', { n: p.count })
  if (p.type === 'phone') {
    if (p.phone.left === null) return p.phone.model
    const min = Math.floor(p.phone.left / 60)
    return min < 1 ? t('Left just now') : t('Left {n} min ago', { n: min })
  }
  return p.gone ? t('Not on the network now') : deviceSub(p.device)
}

function PeerIcon({ p, size = 18 }: { p: Peer; size?: number }) {
  if (p.type === 'all') return <UsersThree size={size} aria-hidden />
  if (p.type === 'phone') return <PhoneIcon kind={p.phone.kind} size={size} />
  return <DeviceIcon kind={p.device.kind} model={p.device.model} size={size} />
}

/** It can be sent to right now. */
const here = (p: Peer) =>
  p.type === 'all' ? p.count > 0 : p.type === 'phone' ? p.phone.left === null : !p.gone

function Bubble({
  x,
  first,
  last,
  retry,
}: {
  x: NearbyTransfer
  first: boolean
  last: boolean
  retry: () => void
}) {
  const [copied, setCopied] = useState(false)
  const out = x.direction === 'out'
  const bad = x.state === 'failed' || x.state === 'declined'
  const all = x.group && 'of' in x ? (x as unknown as { of: number }).of : null
  return (
    <li
      className="msg"
      data-dir={x.direction}
      data-first={first || undefined}
      data-bad={bad || undefined}
    >
      <p className="bubble" translate="no">
        {x.text}
      </p>
      {bad ? (
        <button className="icon-btn msg-act" aria-label={t('Send again')} onClick={retry}>
          <ArrowClockwise size={15} aria-hidden />
        </button>
      ) : (
        <button
          className="icon-btn msg-act"
          aria-label={copied ? t('Copied') : t('Copy')}
          data-done={copied || undefined}
          onClick={() => void copyText(x.text ?? '', setCopied)}
        >
          {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
        </button>
      )}
      {(last || bad) && (
        <span className="msg-time num">
          {bad ? (
            x.state === 'declined' ? (
              t('They declined')
            ) : (
              (tb(x.error) ?? t('Not sent'))
            )
          ) : x.state === 'asking' ? (
            <>
              <Clock size={12} aria-hidden /> {t('Sending')}
            </>
          ) : (
            <>
              {out && <Check size={12} aria-hidden />}{' '}
              {all ? t('Sent to {n}', { n: all }) : clock(x.at)}
            </>
          )}
        </span>
      )}
    </li>
  )
}

/** Details: a phone's name and removing it; a computer's trust. */
function Details({ p, view, close }: { p: Peer; view: NearbyView; close: () => void }) {
  const act = useApp((s) => s.act)
  const ref = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(p.name)
  const [removing, setRemoving] = useState(false)
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal()
  }, [])
  const trust = view.trusted.find((x) => p.type === 'device' && same(x.fingerprint, p.id))
  return (
    <dialog ref={ref} className="dialog" aria-labelledby="peer-title" onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (p.type === 'phone' && !removing && name.trim())
            void act((b) => b.nearbyPhoneRename(p.id, name)).then(close)
        }}
      >
        <header className="dialog-head">
          <h2 id="peer-title" translate={removing ? undefined : 'no'}>
            {removing ? t('Remove {name}?', { name: p.name }) : p.name}
          </h2>
        </header>
        {removing ? (
          <p className="dialog-text">
            {t('The code changes too. Phones already connected stay on.')}
          </p>
        ) : p.type === 'phone' ? (
          <label className="field">
            <span>{t('Name')}</span>
            <input
              type="text"
              name="phone-name"
              autoComplete="off"
              maxLength={40}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        ) : (
          <p className="dialog-text">
            {trust
              ? t('Trusted since {date}. Sends without asking.', { date: shortDate(trust.since) })
              : t('Asks before it sends you anything.')}
          </p>
        )}
        <footer className="dialog-foot">
          {removing ? (
            <>
              <button
                type="button"
                className="btn btn-ghost"
                autoFocus
                onClick={() => setRemoving(false)}
              >
                {t('Cancel')}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void act((b) => b.nearbyPhoneRemove(p.id)).then(close)}
              >
                {t('Remove')}
              </button>
            </>
          ) : (
            <>
              {p.type === 'phone' && (
                <button
                  type="button"
                  className="btn btn-danger foot-start"
                  onClick={() => setRemoving(true)}
                >
                  {t('Remove')}
                </button>
              )}
              {trust && (
                <button
                  type="button"
                  className="btn btn-danger foot-start"
                  onClick={() => void act((b) => b.nearbyForget(trust.fingerprint)).then(close)}
                >
                  {t('Forget')}
                </button>
              )}
              <button type="button" className="btn btn-ghost" onClick={close}>
                {p.type === 'phone' ? t('Cancel') : t('Done')}
              </button>
              {p.type === 'phone' && (
                <button type="submit" className="btn btn-primary" disabled={!name.trim()}>
                  {t('Save')}
                </button>
              )}
            </>
          )}
        </footer>
      </form>
    </dialog>
  )
}

/** Who to show: a strip of everyone, when there's more than one. */
function Strip({ others, p, view }: { others: Peer[]; p: Peer; view: NearbyView }) {
  const setOpen = useApp((s) => s.setNearbyOpen)
  const seen = useApp((s) => s.nearbySeen)
  return (
    <nav className="strip" aria-label={t('Devices')}>
      {others.map((o) => {
        const fresh = o.type === 'all' ? 0 : unread(view.transfers, o.id, seen)
        return (
          <button
            key={o.id}
            type="button"
            data-left={(!here(o) && o.type !== 'all') || undefined}
            data-hue={o.type === 'phone' ? hue(o.id) : undefined}
            // Empty: files dropped on it go nowhere, never to whoever is open below.
            data-device={o.type === 'all' || !here(o) ? '' : o.id}
            aria-current={same(o.id, p.id)}
            aria-label={fresh ? t('{name}, {n} new', { name: o.name, n: fresh }) : o.name}
            title={o.name}
            onClick={() => setOpen(o.id)}
          >
            <PeerIcon p={o} size={20} />
            {fresh > 0 && (
              <span className="peer-n num" aria-hidden>
                {fresh}
              </span>
            )}
          </button>
        )
      })}
    </nav>
  )
}

/** A phone's colour in the strip, always the same for the same phone. */
const hue = (id: string) => [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 4, 0)

/** One device's files and chat, beside the radar. */
export function NearbyPeer({ p, view, others }: { p: Peer; view: NearbyView; others: Peer[] }) {
  // Everything typed and scrolled belongs to one device.
  return (
    <section
      className="peer"
      aria-label={p.name}
      data-strip={others.length > 1 || undefined}
      data-device={p.type === 'all' ? undefined : p.id}
    >
      {others.length > 1 && <Strip others={others} p={p} view={view} />}
      <Inside key={p.id} p={p} view={view} />
    </section>
  )
}

function Inside({ p, view }: { p: Peer; view: NearbyView }) {
  const id = p.id
  const act = useApp((s) => s.act)
  const backend = useApp((s) => s.backend)
  const side = useApp((s) => s.nearbySide)
  const setOpen = useApp((s) => s.setNearbyOpen)
  const setPanel = useApp((s) => s.setNearbyPanel)
  const read = useApp((s) => s.nearbyRead)
  const text = useApp((s) => s.nearbyDrafts[id] ?? '')
  const setDraft = useApp((s) => s.setNearbyDraft)
  const [info, setInfo] = useState(false)
  // Back to where it was opened from.
  const close = () => {
    setPanel(false)
    setTimeout(() =>
      document
        .querySelector<HTMLElement>(`.radar-node[data-device="${CSS.escape(id)}"]`)
        ?.focus({ preventScroll: true }),
    )
  }
  const list = useRef<HTMLDivElement>(null)
  // A scan opens a fresh browser: it may be a phone that was here before. Phones
  // can share an address, so a person says so, nothing is joined by itself.
  const old =
    p.type === 'phone' && p.phone.maybe !== null
      ? view.phone?.phones.find((x) => x.id === (p.type === 'phone' ? p.phone.maybe : null))
      : undefined

  const rows = useMemo(() => rowsOf(view.transfers, id, t('All phones')), [view.transfers, id])
  const texts = rows.filter((x) => x.text !== null)
  const files = useMemo(() => groupTransfers(rows.filter((x) => x.text === null)), [rows])
  // Only what's showing is read; the other side keeps its count.
  const seen = useApp((s) => s.nearbySeen)
  const newTexts = unreadOn(view.transfers, id, 'chat', seen)
  const top = newest(rows.filter((x) => (x.text !== null) === (side === 'chat')))
  useEffect(() => {
    if (top) read(seenKey(id, side), top)
  }, [id, side, top, read])
  // The newest message stays in sight.
  const count = texts.reduce((n, x) => Math.max(n, x.seq), 0)
  useLayoutEffect(() => {
    if (side === 'chat' && list.current) list.current.scrollTop = list.current.scrollHeight
  }, [side, count])

  const long = new TextEncoder().encode(text).length > MAX_TEXT
  const sendText = (body: string) =>
    act(async (b) => {
      if (p.type === 'device') await b.nearbySendText(p.id, body)
      else await b.nearbyPhoneText(p.type === 'all' ? null : p.id, body)
    })
  const say = async () => {
    if (!text.trim() || long) return
    const body = text
    setDraft(id, () => '')
    // It wasn't taken: the words come back to this device, before anything typed
    // since, also when another one is open by now.
    if (!(await sendText(body))) setDraft(id, (now) => (now ? `${body}\n${now}` : body))
  }
  const sendFiles = () =>
    act(async (b) => {
      const paths = await b.nearbyPick()
      if (!paths.length) return
      if (p.type === 'device') await b.nearbySend(p.id, paths)
      else await b.nearbyPhoneSend(p.type === 'all' ? null : p.id, paths)
    })
  const tabs: ['files' | 'chat', string, number][] = [
    ['files', t('Files'), files.length],
    ['chat', t('Chat'), newTexts],
  ]
  return (
    <div
      className="peer-in"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !info) close()
      }}
    >
      <header className="peer-head">
        <PeerIcon p={p} />
        <h2 translate={p.type === 'all' ? undefined : 'no'} title={p.name}>
          {p.name}
        </h2>
        <span className="muted peer-sub">{peerSub(p)}</span>
        {p.type !== 'all' && (
          <button
            className="icon-btn"
            aria-label={t('Details of {name}', { name: p.name })}
            onClick={() => setInfo(true)}
          >
            <Info size={16} aria-hidden />
          </button>
        )}
        <button className="icon-btn" aria-label={t('Close')} onClick={close}>
          <X size={16} aria-hidden />
        </button>
      </header>
      {old && p.type === 'phone' && (
        <div className="peer-same" role="status">
          <p>{tr('Same phone as {name}?', { name: <b translate="no">{old.name}</b> })}</p>
          <button
            className="tile-btn tile-view"
            onClick={() => void act((b) => b.nearbyPhoneSame(p.id, old.id, true))}
          >
            {t('Yes, put them together')}
          </button>
          <button
            className="tile-btn"
            onClick={() => void act((b) => b.nearbyPhoneSame(p.id, old.id, false))}
          >
            {t('No')}
          </button>
        </div>
      )}
      <div className="peer-tabs" role="tablist" aria-label={t('View')}>
        {tabs.map(([k, label, n]) => (
          <button
            key={k}
            type="button"
            role="tab"
            id={`peer-tab-${k}`}
            aria-selected={side === k}
            aria-controls="peer-body"
            tabIndex={side === k ? 0 : -1}
            onClick={() => setOpen(id, k)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
              e.preventDefault()
              const to = k === 'files' ? 'chat' : 'files'
              setOpen(id, to)
              document.getElementById(`peer-tab-${to}`)?.focus()
            }}
          >
            {label}
            {n > 0 && <span className="peer-n num">{n}</span>}
          </button>
        ))}
      </div>
      <div
        ref={list}
        className="peer-body"
        id="peer-body"
        role="tabpanel"
        aria-labelledby={`peer-tab-${side}`}
        tabIndex={0}
      >
        {side === 'files' ? (
          files.length ? (
            <Tiles rows={files} who={false} />
          ) : (
            <p className="peer-none muted">
              <PaperPlaneTilt size={26} aria-hidden />
              {p.type === 'all' ? t('Nothing sent yet') : t('Drop files here')}
            </p>
          )
        ) : texts.length ? (
          <div className="msg-log" role="log" aria-label={t('Messages')}>
            <ul className="msgs">
              {texts.map((x, i) => (
                <Bubble
                  key={x.id}
                  x={x}
                  first={texts[i - 1]?.direction !== x.direction}
                  last={texts[i + 1]?.direction !== x.direction}
                  retry={() =>
                    // The old row goes only once a new one has taken its place.
                    void sendText(x.text ?? '').then((ok) => {
                      if (ok) void act((b) => b.nearbyClear(x.id))
                    })
                  }
                />
              ))}
            </ul>
          </div>
        ) : (
          <p className="peer-none muted">
            <ChatCircleText size={26} aria-hidden />
            {t('No messages yet')}
          </p>
        )}
      </div>
      <footer className="peer-foot">
        {!here(p) ? (
          <p className="peer-left muted">
            <WifiSlash size={16} aria-hidden />
            {p.type === 'phone'
              ? t('Left. It comes back with the same link.')
              : p.type === 'all'
                ? t('No phone is connected.')
                : t('Not on the network now')}
          </p>
        ) : side === 'files' ? (
          <button className="btn btn-primary" disabled={!backend} onClick={() => void sendFiles()}>
            <PaperPlaneTilt size={16} aria-hidden /> {t('Send files')}
          </button>
        ) : (
          <form
            className="peer-say"
            onSubmit={(e) => {
              e.preventDefault()
              void say()
            }}
          >
            {long && (
              <p className="field-help warn" role="alert">
                {t('Up to 64 KB fits here. Send longer text as a file.')}
              </p>
            )}
            <textarea
              aria-label={t('Message')}
              name="message"
              rows={1}
              placeholder={t('Message')}
              value={text}
              onChange={(e) => {
                const typed = e.target.value
                setDraft(id, () => typed)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void say()
                }
              }}
            />
            <button
              type="submit"
              className="icon-btn icon-btn-primary"
              aria-label={t('Send')}
              disabled={!text.trim() || long}
            >
              <PaperPlaneTilt size={16} aria-hidden />
            </button>
          </form>
        )}
      </footer>
      {info && <Details p={p} view={view} close={() => setInfo(false)} />}
    </div>
  )
}
