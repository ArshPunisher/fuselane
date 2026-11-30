import type { CSSProperties, ReactNode } from 'react'
import { Laptop, ShieldCheck } from '@phosphor-icons/react'
import { useApp } from '../lib/store'
import { t } from '../lib/i18n'
import { herePhones, same, unread } from '../lib/nearbyPeers'
import type { NearbyView } from '../lib/types'
import { deviceSub, DeviceIcon, live, PhoneIcon, Ring } from './nearbyShared'

/** Where each device sits around this computer: evenly spaced, starting at the top. */
function orbit(n: number, i: number): { x: number; y: number } {
  const angle = (-90 + (360 / Math.max(1, n)) * i + (n === 2 ? 30 : 0)) * (Math.PI / 180)
  return { x: 50 + 34 * Math.cos(angle), y: 46 + 33 * Math.sin(angle) }
}

/** A place on the radar: a device on the network, or a phone on the phone page. */
interface Spot {
  id: string
  name: string
  sub: string
  icon: ReactNode
  trusted: boolean
  phone: boolean
}

function spots(v: NearbyView): Spot[] {
  return [
    ...herePhones(v).map((p) => ({
      id: p.id,
      name: p.name,
      sub: t('In its browser'),
      icon: <PhoneIcon kind={p.kind} />,
      trusted: false,
      phone: true,
    })),
    ...v.devices.map((d) => ({
      id: d.fingerprint,
      name: d.alias,
      sub: deviceSub(d),
      icon: <DeviceIcon kind={d.kind} model={d.model} />,
      trusted: d.trusted,
      phone: false,
    })),
  ]
}

/**
 * The space view: this computer in the middle, devices around it. A slow sweep
 * looks for devices (motion 1); found ones spring in; files dragged over one lift
 * it (motion 2); a transfer runs as a beam of dots between the two (motion 3) with
 * a progress ring around the device (motion 4).
 */
export function Radar({
  view,
  over,
  picked,
}: {
  view: NearbyView
  over: string | null
  picked: string | null
}) {
  const { me, transfers } = view
  const seen = useApp((s) => s.nearbySeen)
  const setOpen = useApp((s) => s.setNearbyOpen)
  const devices = spots(view)
  // New files open on Files, everything else on Chat.
  const side = (d: Spot, fresh: number) => {
    const last = transfers.find((x) => x.direction === 'in' && same(x.peer, d.id))
    return fresh && last?.text === null ? 'files' : 'chat'
  }
  // A row whose sender couldn't be checked has no id: it shows by its name.
  // A file waiting to be saved on a phone isn't moving, so it draws nothing.
  const active = (d: Spot) =>
    transfers.find(
      (x) =>
        live(x) &&
        (x.peer
          ? same(x.peer, d.id)
          : x.device === d.name && devices.filter((o) => o.name === d.name).length === 1) &&
        !(d.phone && x.state === 'asking'),
    )
  return (
    <div
      className="radar"
      data-searching={devices.length === 0 || undefined}
      data-many={devices.length > 7 || undefined}
    >
      <div className="radar-rings" aria-hidden>
        <i />
        <i />
        <i />
        <span className="radar-sweep" />
      </div>
      <svg className="radar-beams" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        {devices.map((d, i) => {
          const x = active(d)
          if (!x) return null
          const p = orbit(devices.length, i)
          const inward = x.direction === 'in'
          return (
            <line
              key={d.id}
              className="beam"
              data-wait={x.state === 'asking' || undefined}
              x1={inward ? p.x : 50}
              y1={inward ? p.y : 50}
              x2={inward ? 50 : p.x}
              y2={inward ? 50 : p.y}
              vectorEffect="non-scaling-stroke"
            />
          )
        })}
      </svg>
      <div className="radar-me">
        <span className="radar-me-tile">
          <Laptop size={26} aria-hidden />
        </span>
        <span className="radar-me-name" translate="no">
          {me}
        </span>
        <span className="radar-me-sub">{t('This computer')}</span>
      </div>
      {devices.length === 0 && (
        <p className="radar-empty">
          {t('No one here yet. Open Fuselane or LocalSend on the other device, on this Wi-Fi.')}
        </p>
      )}
      {devices.map((d, i) => {
        const p = orbit(devices.length, i)
        const x = active(d)
        const fresh = unread(transfers, d.id, seen)
        const progress = x && x.state !== 'asking' && x.size ? x.done / x.size : null
        return (
          <button
            key={d.id}
            type="button"
            className="radar-node"
            data-device={d.id}
            data-over={same(over, d.id) || undefined}
            data-busy={x ? x.state : undefined}
            style={{ '--x': `${p.x}%`, '--y': `${p.y}%`, '--i': i } as CSSProperties}
            onClick={() => {
              setOpen(d.id, side(d, fresh))
              // On a narrow window the panel is under the radar.
              setTimeout(() =>
                document.querySelector('.nearby-side')?.scrollIntoView({ block: 'nearest' }),
              )
            }}
            aria-pressed={same(picked, d.id)}
            aria-label={
              fresh
                ? t('Open {name}, {n} new', { name: d.name, n: fresh })
                : t('Open {name}', { name: d.name })
            }
            title={t('Click to open, or drop files here')}
          >
            <span className="radar-node-tile">
              <Ring value={x ? progress : null} size={64} />
              {d.icon}
              {fresh > 0 && (
                <span className="radar-new num" aria-hidden>
                  {fresh}
                </span>
              )}
              {d.trusted && (
                <span className="radar-trust" title={t('Trusted')}>
                  <ShieldCheck size={12} weight="fill" aria-hidden />
                </span>
              )}
            </span>
            <span className="radar-node-name" translate="no">
              {d.name}
            </span>
            <span className="radar-node-sub">
              {x
                ? x.state === 'asking'
                  ? t('Waiting for them…')
                  : `${Math.floor((progress ?? 0) * 100)}%`
                : d.sub}
            </span>
          </button>
        )
      })}
    </div>
  )
}
