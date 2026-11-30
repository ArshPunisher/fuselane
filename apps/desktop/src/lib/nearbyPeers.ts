import type { DeviceView, NearbyTransfer, NearbyView, PhoneDevice } from './types'

/** Every phone at once, as if it were a device. */
export const ALL_PHONES = 'all'

/** Someone to send to: a device on the network, a phone on the phone page, or every phone. */
export type Peer =
  | { type: 'device'; id: string; name: string; device: DeviceView; gone: boolean }
  | { type: 'phone'; id: string; name: string; phone: PhoneDevice }
  | { type: 'all'; id: typeof ALL_PHONES; name: string; count: number }

export const isPhoneId = (id: string) => id.startsWith('ph-')

/** Phones that are here now (the ones that left come after everyone else). */
export const herePhones = (v: NearbyView) => v.phone?.phones.filter((p) => p.left === null) ?? []

/** Everyone with a panel: all phones (with two here), phones, ones that left, devices. */
export function peerIds(v: NearbyView): string[] {
  const here = herePhones(v)
  const left = v.phone?.phones.filter((p) => p.left !== null) ?? []
  return [
    ...(here.length > 1 ? [ALL_PHONES] : []),
    ...here.map((p) => p.id),
    ...left.map((p) => p.id),
    ...v.devices.map((d) => d.fingerprint),
  ]
}

/** Who `id` is. Null for a phone that's been removed; a device that's off the network is `gone`. */
export function peerOf(
  v: NearbyView,
  id: string,
  allName: string,
  last: DeviceView | null = null,
): Peer | null {
  if (id === ALL_PHONES) {
    const count = herePhones(v).length
    return v.phone ? { type: 'all', id, name: allName, count } : null
  }
  if (isPhoneId(id)) {
    const phone = v.phone?.phones.find((p) => p.id === id)
    return phone ? { type: 'phone', id, name: phone.name, phone } : null
  }
  const device = v.devices.find((d) => same(d.fingerprint, id))
  if (device) return { type: 'device', id, name: device.alias, device, gone: false }
  return last && same(last.fingerprint, id)
    ? { type: 'device', id, name: last.alias, device: last, gone: true }
    : null
}

/** Fingerprints are hex, written in either case. */
export function same(a: string | null, b: string | null): boolean {
  return a !== null && b !== null && a.toLowerCase() === b.toLowerCase()
}

/**
 * Sent to every phone at once is one row: waiting while any phone still is, and
 * how many have it.
 */
export interface AllRow extends NearbyTransfer {
  have: number
  of: number
}

export function collapseGroups(transfers: NearbyTransfer[], allName: string): NearbyTransfer[] {
  const groups = new Map<string, NearbyTransfer[]>()
  for (const x of transfers) if (x.group) groups.set(x.group, [...(groups.get(x.group) ?? []), x])
  const out: NearbyTransfer[] = []
  const shown = new Set<string>()
  for (const x of transfers) {
    if (!x.group) {
      out.push(x)
      continue
    }
    if (shown.has(x.group)) continue
    shown.add(x.group)
    const rows = groups.get(x.group) ?? [x]
    const have = rows.filter((r) => r.state === 'done').length
    const waiting = rows.some((r) => r.state === 'asking')
    const row: AllRow = {
      ...x,
      id: x.group,
      device: allName,
      state: waiting ? 'asking' : have ? 'done' : 'cancelled',
      seq: Math.min(...rows.map((r) => r.seq)),
      have,
      of: rows.length,
    }
    out.push(row)
  }
  return out
}

/** One peer's rows, in the order they happened. */
export function rowsOf(transfers: NearbyTransfer[], id: string, allName: string): NearbyTransfer[] {
  const mine =
    id === ALL_PHONES
      ? collapseGroups(
          transfers.filter((x) => x.group !== null),
          allName,
        )
      : transfers.filter((x) => same(x.peer, id))
  return [...mine].sort((a, b) => a.seq - b.seq)
}

/** Where a peer's last look at one side is kept in `nearbySeen`. */
export const seenKey = (id: string, side: 'files' | 'chat') => `${id}/${side}`

/** What has arrived on one side since it was last looked at (a selection counts once). */
export function unreadOn(
  transfers: NearbyTransfer[],
  id: string,
  side: 'files' | 'chat',
  seen: Record<string, number>,
): number {
  const after = seen[seenKey(id, side)] ?? 0
  return new Set(
    transfers
      .filter(
        (x) =>
          x.direction === 'in' &&
          same(x.peer, id) &&
          x.seq > after &&
          (x.text !== null) === (side === 'chat'),
      )
      .map((x) => x.batch ?? x.id),
  ).size
}

/** What has arrived from a peer since it was last looked at, on either side. */
export const unread = (transfers: NearbyTransfer[], id: string, seen: Record<string, number>) =>
  unreadOn(transfers, id, 'files', seen) + unreadOn(transfers, id, 'chat', seen)

export const newest = (rows: NearbyTransfer[]) => rows.reduce((n, x) => Math.max(n, x.seq), 0)
