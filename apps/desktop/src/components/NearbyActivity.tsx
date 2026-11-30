import { useState } from 'react'
import { Check, DownloadSimple, FolderOpen, PaperPlaneTilt, X } from '@phosphor-icons/react'
import { useApp } from '../lib/store'
import { bytes } from '../lib/format'
import { mark, t, tb, tr } from '../lib/i18n'
import { isPhoneId, type AllRow } from '../lib/nearbyPeers'
import type { ActivityRow } from '../lib/nearbyGroups'
import type { NearbyTransfer } from '../lib/types'
import { live, Ring } from './nearbyShared'

/** Copies, and shows a tick for a moment only when it worked. */
export async function copyText(text: string, shown: (on: boolean) => void) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    return
  }
  shown(true)
  setTimeout(() => shown(false), 1400)
}

const STATE_WORD: Record<NearbyTransfer['state'], string> = {
  asking: mark('Waiting for them to accept'),
  sending: mark('Sending'),
  receiving: mark('Receiving'),
  done: mark('Done'),
  declined: mark('They declined'),
  failed: mark("Didn't arrive"),
  cancelled: mark('Cancelled'),
}

/** What a row says about itself. Files for phones wait there until they're saved. */
export function stateWord(x: NearbyTransfer): string {
  const all = x as Partial<AllRow>
  if (x.group && all.of && x.text === null && x.state !== 'cancelled')
    return t('Saved on {n} of {total}', { n: all.have ?? 0, total: all.of })
  if (x.direction === 'out' && x.peer && isPhoneId(x.peer)) {
    if (x.state === 'asking') return t('Waiting on the phone')
    if (x.state === 'done' && x.text === null) return t('Saved')
  }
  return t(STATE_WORD[x.state])
}

/** Files shown at a time inside an opened selection (it can hold thousands). */
const PAGE = 100

/**
 * Many files sent together are one tile: "Sending 23 of 451 files" and one bar
 * for all the bytes. Opening it lists the files, a page at a time.
 */
export function BatchTile({ row }: { row: Extract<ActivityRow, { kind: 'batch' }> }) {
  const act = useApp((s) => s.act)
  const [open, setOpen] = useState(false)
  const [shown, setShown] = useState(PAGE)
  const running = row.state === 'asking' || row.state === 'sending' || row.state === 'receiving'
  const pct = row.bytes ? Math.min(1, row.done / row.bytes) : 0
  const out = row.direction === 'out'
  const title =
    row.state === 'done'
      ? t(out ? 'Sent {n} files' : 'Received {n} files', { n: row.files })
      : running
        ? t(out ? 'Sending {done} of {total} files' : 'Receiving {done} of {total} files', {
            done: row.filesDone,
            total: row.files,
          })
        : t('Stopped after {done} of {total} files', { done: row.filesDone, total: row.files })
  const name = t('{n} files', { n: row.files })
  const first = row.items.find((x) => x.error)?.error ?? null
  const saved = out ? undefined : row.items.find((x) => x.state === 'done' && x.path)
  const items = open ? row.items.slice(0, shown) : []
  return (
    <li className="activity activity-batch" data-state={row.state} data-dir={row.direction}>
      <span className="activity-ic" aria-hidden>
        <Ring value={row.state === 'done' ? 1 : running ? pct : null} size={38} />
        {row.state === 'done' ? (
          <Check size={16} weight="bold" className="done-check" />
        ) : out ? (
          <PaperPlaneTilt size={16} />
        ) : (
          <DownloadSimple size={16} />
        )}
      </span>
      <span className="activity-text">
        <span className="activity-name" title={title}>
          {title}
        </span>
        <span className="activity-meta">
          {tr(out ? 'To {device}.' : 'From {device}.', {
            device: <span translate="no">{row.device}</span>,
          })}{' '}
          {first ? tb(first) : null}
          {running && row.bytes > 0 && (
            <span>
              {' '}
              {tr('{done} of {total}', {
                done: <span className="num">{bytes(row.done)}</span>,
                total: <span className="num">{bytes(row.bytes)}</span>,
              })}
            </span>
          )}
        </span>
        {running && (
          <span
            className="activity-bar"
            role="progressbar"
            aria-label={title}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(pct * 100)}
          >
            <span style={{ width: `${pct * 100}%` }} />
          </span>
        )}
        <button
          className="btn btn-ghost btn-sm batch-toggle"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? t('Hide files') : t('Show files')}
        </button>
      </span>
      <span className="activity-actions">
        {running ? (
          <button
            className="btn btn-ghost btn-sm"
            aria-label={t('Cancel {name}', { name })}
            onClick={() => act((b) => b.nearbyCancel(row.key))}
          >
            {t('Cancel')}
          </button>
        ) : (
          <>
            {saved && (
              <button
                className="icon-btn"
                aria-label={t('Show {name} in its folder', { name })}
                title={t('Show')}
                onClick={() => act((b) => b.nearbyReveal(saved.id))}
              >
                <FolderOpen size={16} aria-hidden />
              </button>
            )}
            <button
              className="icon-btn"
              aria-label={t('Clear {name}', { name })}
              onClick={() => act((b) => b.nearbyClear(row.key))}
            >
              <X size={16} aria-hidden />
            </button>
          </>
        )}
      </span>
      {open && (
        <ul className="batch-files">
          {items.map((x) => (
            <li key={x.id} data-state={x.state}>
              <span className="batch-file-name" translate="no" title={x.name}>
                {x.name}
              </span>
              <span className="muted">{x.error ? tb(x.error) : t(STATE_WORD[x.state])}</span>
            </li>
          ))}
          {row.items.length > shown && (
            <li>
              <button className="btn btn-ghost btn-sm" onClick={() => setShown((n) => n + PAGE)}>
                {t('Show more')}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  )
}
