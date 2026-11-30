import { useEffect, useRef, useState } from 'react'
import { DesktopTower, DeviceMobile, DeviceTablet, Laptop } from '@phosphor-icons/react'
import { useVisibleInterval } from '../lib/poll'
import { intlLocale, t } from '../lib/i18n'
import type { DeviceView, NearbyTransfer, PhoneDevice } from '../lib/types'

/** "Mac", "Windows", "Linux", or what a LocalSend device says it is. */
export function deviceSub(d: Pick<DeviceView, 'model' | 'fuselane' | 'kind'>): string {
  const m = d.model ?? ''
  if (d.fuselane) {
    if (/macos/i.test(m)) return 'Mac'
    if (/windows/i.test(m)) return 'Windows'
    if (/linux/i.test(m)) return 'Linux'
    return 'Fuselane'
  }
  const what = m || (d.kind === 'mobile' ? t('Phone') : t('Computer'))
  return t('{what}, via LocalSend', { what })
}

export function DeviceIcon({
  kind,
  model,
  size = 22,
}: {
  kind: string
  model: string | null
  size?: number
}) {
  if (kind === 'mobile') return <DeviceMobile size={size} aria-hidden />
  if (/windows/i.test(model ?? '')) return <DesktopTower size={size} aria-hidden />
  return <Laptop size={size} aria-hidden />
}

/** "2 Oct" from "2026-10-02", the way the system writes dates. */
export function shortDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00`)
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short' })
}

/** Seconds left, counting down every second from the backend's last value. */
export function useSecondsLeft(seconds: number | null): number | null {
  const until = useRef(seconds === null ? 0 : Date.now() + seconds * 1000)
  const [, tick] = useState(0)
  useEffect(() => {
    until.current = seconds === null ? 0 : Date.now() + seconds * 1000
  }, [seconds])
  useVisibleInterval(
    () => {
      if (seconds !== null) tick((n) => n + 1)
    },
    1000,
    false,
  )
  if (seconds === null) return null
  return Math.max(0, Math.round((until.current - Date.now()) / 1000))
}

export const live = (x: NearbyTransfer) =>
  x.state === 'asking' || x.state === 'sending' || x.state === 'receiving'

/** A ring that fills with progress (0..1); just the track when unknown. */
export function Ring({
  value,
  size,
  stroke = 3,
}: {
  value: number | null
  size: number
  stroke?: number
}) {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  return (
    <svg className="ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
      <circle className="ring-track" cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke} />
      {value !== null && (
        <circle
          className="ring-fill"
          cx={size / 2}
          cy={size / 2}
          r={r}
          strokeWidth={stroke}
          strokeDasharray={c}
          strokeDashoffset={c * (1 - Math.max(0, Math.min(1, value)))}
        />
      )}
    </svg>
  )
}

/** A phone on the phone page, drawn as what it is. */
export function PhoneIcon({ kind, size = 22 }: { kind: PhoneDevice['kind']; size?: number }) {
  if (kind === 'tablet') return <DeviceTablet size={size} aria-hidden />
  if (kind === 'computer') return <Laptop size={size} aria-hidden />
  return <DeviceMobile size={size} aria-hidden />
}
