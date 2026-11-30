import { useState } from 'react'
import {
  AppWindow,
  ArrowDown,
  ArrowSquareOut,
  ArrowUp,
  Check,
  Copy,
  File,
  FileArchive,
  FileAudio,
  FileDoc,
  FileImage,
  FilePdf,
  FilePpt,
  FileText,
  FileVideo,
  FileXls,
  FolderOpen,
  Play,
  X,
  type Icon,
} from '@phosphor-icons/react'
import { useApp } from '../lib/store'
import { fileKind, viewable, type FileKind } from '../lib/fileKinds'
import { bytes } from '../lib/format'
import { t, tb, tr } from '../lib/i18n'
import { useThumb } from '../lib/thumbs'
import type { ActivityRow } from '../lib/nearbyGroups'
import type { NearbyTransfer } from '../lib/types'
import { BatchTile, copyText, stateWord } from './NearbyActivity'
import { live } from './nearbyShared'

const ICONS: Record<FileKind, Icon> = {
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  pdf: FilePdf,
  text: FileText,
  doc: FileDoc,
  sheet: FileXls,
  slides: FilePpt,
  archive: FileArchive,
  app: AppWindow,
  other: File,
}

function Direction({ out }: { out: boolean }) {
  return (
    <span className="tile-dir" aria-hidden>
      {out ? <ArrowUp size={12} weight="bold" /> : <ArrowDown size={12} weight="bold" />}
    </span>
  )
}

/** A file's picture, or its kind's icon, and which way it went. */
export function FilePic({
  id,
  name,
  out,
  ready,
  pct,
}: {
  id: string
  name: string
  out: boolean
  /** The file is there to make a picture from. */
  ready: boolean
  pct?: number | undefined
}) {
  const backend = useApp((s) => s.backend)
  const thumb = useThumb(id, name, backend?.nearbyFileUrl ?? null, ready)
  const kind = fileKind(name)
  const KindIcon = ICONS[kind]
  return (
    <div className="tile-pic" data-kind={kind}>
      <KindIcon size={34} aria-hidden />
      {thumb && <img src={thumb} alt="" />}
      {thumb && kind === 'video' && (
        <span className="tile-play" aria-hidden>
          <Play size={16} weight="fill" />
        </span>
      )}
      <Direction out={out} />
      {pct !== undefined && <span className="tile-pct num">{Math.floor(pct * 100)}%</span>}
    </div>
  )
}

/** A file: its picture or its kind's icon, what it's doing, View, and its folder. */
function FileTile({ x, who }: { x: NearbyTransfer; who: boolean }) {
  const act = useApp((s) => s.act)
  const running = live(x)
  const done = x.state === 'done'
  const out = x.direction === 'out'
  // A file sent from here can be looked at while it's still going.
  const mine = x.path !== null && (done || out)
  const pct = x.size ? Math.min(1, x.done / x.size) : 0
  const moving = running && x.state !== 'asking'
  const look = mine && viewable(x.name)
  return (
    <li className="activity tile" data-state={x.state} data-dir={x.direction}>
      <FilePic id={x.id} name={x.name} out={out} ready={mine} pct={moving ? pct : undefined} />
      <div className="tile-text">
        <span className="activity-name" translate="no" title={x.name}>
          {x.name}
        </span>
        <span className="activity-meta">
          {who &&
            tr(out ? 'To {device}.' : 'From {device}.', {
              device: <span translate="no">{x.device}</span>,
            })}{' '}
          {x.error
            ? tb(x.error)
            : done && stateWord(x) === t('Done')
              ? bytes(x.size)
              : stateWord(x)}
        </span>
        {moving && (
          <span
            className="activity-bar"
            role="progressbar"
            aria-label={x.name}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(pct * 100)}
          >
            <span style={{ width: `${pct * 100}%` }} />
          </span>
        )}
      </div>
      <div className="tile-acts">
        {running ? (
          <button
            className="tile-btn"
            aria-label={t('Cancel {name}', { name: x.name })}
            onClick={() => act((b) => b.nearbyCancel(x.id))}
          >
            <X size={14} aria-hidden /> {t('Cancel')}
          </button>
        ) : (
          <>
            {look && (
              <button
                className="tile-btn tile-view"
                aria-label={t('View {name}', { name: x.name })}
                onClick={() => act((b) => b.nearbyView(x.id))}
              >
                <ArrowSquareOut size={14} aria-hidden /> {t('View')}
              </button>
            )}
            {mine &&
              (look ? (
                <button
                  className="icon-btn"
                  aria-label={t('Show {name} in its folder', { name: x.name })}
                  title={t('Show')}
                  onClick={() => act((b) => b.nearbyReveal(x.id))}
                >
                  <FolderOpen size={15} aria-hidden />
                </button>
              ) : (
                <button
                  className="tile-btn"
                  aria-label={t('Show {name} in its folder', { name: x.name })}
                  onClick={() => act((b) => b.nearbyReveal(x.id))}
                >
                  <FolderOpen size={14} aria-hidden /> {t('Show')}
                </button>
              ))}
            <button
              className="icon-btn"
              aria-label={t('Clear {name}', { name: x.name })}
              title={t('Clear')}
              onClick={() => act((b) => b.nearbyClear(x.id))}
            >
              <X size={15} aria-hidden />
            </button>
          </>
        )}
      </div>
    </li>
  )
}

/** A text: what it says, and Copy. */
function TextTile({ x }: { x: NearbyTransfer }) {
  const act = useApp((s) => s.act)
  const [copied, setCopied] = useState(false)
  const out = x.direction === 'out'
  return (
    <li className="activity tile tile-words" data-state={x.state} data-dir={x.direction}>
      <p className="tile-quote" translate="no" title={x.text ?? ''}>
        {x.text}
      </p>
      <div className="tile-acts">
        <span className="activity-meta">
          {tr(out ? 'To {device}.' : 'From {device}.', {
            device: <span translate="no">{x.device}</span>,
          })}{' '}
          {x.error ? tb(x.error) : x.state === 'done' ? null : stateWord(x)}
        </span>
        <button
          className="icon-btn"
          aria-label={copied ? t('Copied') : t('Copy text from {name}', { name: x.device })}
          title={t('Copy')}
          onClick={() => void copyText(x.text ?? '', setCopied)}
        >
          {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
        </button>
        <button
          className="icon-btn"
          aria-label={t('Clear {name}', { name: x.name })}
          title={t('Clear')}
          onClick={() => act((b) => b.nearbyClear(x.id))}
        >
          <X size={15} aria-hidden />
        </button>
      </div>
    </li>
  )
}

/** Files of a finished selection shown before "Show more". */
const MANY = 12

/** A finished selection: its files as tiles of their own. */
function Finished({ items, who }: { items: NearbyTransfer[]; who: boolean }) {
  const [all, setAll] = useState(false)
  const shown = all || items.length <= MANY ? items : items.slice(0, MANY - 1)
  return (
    <>
      {shown.map((x) => (
        <FileTile key={x.id} x={x} who={who} />
      ))}
      {shown.length < items.length && (
        <li className="tile tile-more">
          <button onClick={() => setAll(true)}>
            {t('{n} more', { n: items.length - shown.length })}
          </button>
        </li>
      )}
    </>
  )
}

/** Rows as tiles. `who`: say who each is from (not needed in a device's own panel). */
export function Tiles({ rows, who = true }: { rows: ActivityRow[]; who?: boolean }) {
  return (
    <ul className="tiles">
      {rows.map((r) =>
        r.kind === 'batch' ? (
          r.state === 'done' ? (
            <Finished key={r.key} items={r.items} who={who} />
          ) : (
            <BatchTile key={r.key} row={r} />
          )
        ) : r.x.text !== null ? (
          <TextTile key={r.key} x={r.x} />
        ) : (
          <FileTile key={r.key} x={r.x} who={who} />
        ),
      )}
    </ul>
  )
}
