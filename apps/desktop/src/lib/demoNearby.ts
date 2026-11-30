// Simulated Nearby for the browser demo, mirroring nearby.rs: devices on the
// network, who can see this computer, trusted devices, asking before files
// arrive, and sending with progress. URL parameters:
//   nearby=request  someone asks to send a file a moment after Nearby starts
//   nearby=decline  devices decline what you send
//   nearby=empty    nobody else is on the network
//   nearby=one      one computer on the network
//   nearby=phones   phones scan the code: two here, one that left
import type { DeviceView, NearbyTransfer, NearbyView, PhoneDevice, UiError, UiEvent } from './types'
import type { FileDrop } from './backend'

const MB = 1024 * 1024
const EVERYONE_SECONDS = 600

function err(code: string, message: string, hint: string | null): UiError {
  return { code, message, hint }
}

// A real code for the demo link, made once with a QR library.
export const DEMO_QR =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29" shape-rendering="crispEdges"><path fill="#ffffff" d="M0 0h29v29H0z"/><path stroke="#000000" d="M0 0.5h7m1 0h3m1 0h3m1 0h1m1 0h3m1 0h7M0 1.5h1m5 0h1m2 0h1m2 0h4m2 0h1m3 0h1m5 0h1M0 2.5h1m1 0h3m1 0h1m2 0h2m3 0h1m2 0h3m2 0h1m1 0h3m1 0h1M0 3.5h1m1 0h3m1 0h1m1 0h2m1 0h2m3 0h1m1 0h2m2 0h1m1 0h3m1 0h1M0 4.5h1m1 0h3m1 0h1m1 0h1m2 0h1m5 0h1m4 0h1m1 0h3m1 0h1M0 5.5h1m5 0h1m1 0h2m1 0h2m4 0h4m1 0h1m5 0h1M0 6.5h7m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h7M8 7.5h1m2 0h1m1 0h1m1 0h4M0 8.5h1m3 0h1m1 0h4m3 0h1m2 0h1m1 0h8m2 0h1M2 9.5h1m1 0h1m5 0h2m1 0h2m2 0h2m1 0h1m1 0h7M0 10.5h1m2 0h5m4 0h1m6 0h2m7 0h1M0 11.5h1m1 0h1m2 0h1m3 0h1m1 0h2m1 0h1m1 0h3m1 0h2m1 0h1m3 0h2M0 12.5h2m1 0h1m2 0h2m5 0h3m1 0h1m1 0h1m1 0h5m1 0h1M5 13.5h1m1 0h2m1 0h1m1 0h1m2 0h1m1 0h4m4 0h4M0 14.5h1m5 0h2m5 0h3m4 0h1m1 0h1m5 0h1M1 15.5h2m1 0h2m1 0h1m2 0h4m2 0h3m1 0h1m2 0h1m2 0h3M4 16.5h3m1 0h1m2 0h1m1 0h1m2 0h1m1 0h1m1 0h4m1 0h1m1 0h1M0 17.5h4m4 0h1m2 0h1m1 0h3m4 0h2m5 0h2M2 18.5h2m2 0h2m1 0h1m1 0h1m9 0h1m2 0h3m1 0h1M4 19.5h1m4 0h2m3 0h1m1 0h5m1 0h1m1 0h5M0 20.5h2m1 0h4m3 0h1m1 0h4m1 0h2m1 0h6m2 0h1M8 21.5h2m2 0h1m3 0h3m1 0h1m3 0h1m1 0h1m1 0h1M0 22.5h7m1 0h1m3 0h4m3 0h2m1 0h1m1 0h3m1 0h1M0 23.5h1m5 0h1m5 0h2m2 0h1m1 0h1m1 0h1m3 0h5M0 24.5h1m1 0h3m1 0h1m1 0h4m1 0h1m2 0h1m1 0h7m2 0h1M0 25.5h1m1 0h3m1 0h1m4 0h1m1 0h2m5 0h1m2 0h4M0 26.5h1m1 0h3m1 0h1m2 0h2m1 0h2m3 0h1m3 0h2m3 0h3M0 27.5h1m5 0h1m3 0h2m4 0h3m3 0h3m2 0h2M0 28.5h7m1 0h5m1 0h2m1 0h1m1 0h9"/></svg>'

export function createDemoNearby(params: URLSearchParams, emit: () => (e: UiEvent) => void) {
  const mode = params.get('nearby')
  const devices: DeviceView[] =
    mode === 'empty'
      ? []
      : [
          {
            fingerprint: 'A1',
            alias: "Maya's MacBook Air",
            kind: 'desktop',
            model: 'Fuselane (macos)',
            trusted: true,
            fuselane: true,
          },
          {
            fingerprint: 'B2',
            alias: 'STUDIO-PC',
            kind: 'desktop',
            model: 'Fuselane (windows)',
            trusted: true,
            fuselane: true,
          },
          {
            fingerprint: 'C3',
            alias: "Ravi's ThinkPad",
            kind: 'desktop',
            model: 'Fuselane (linux)',
            trusted: false,
            fuselane: true,
          },
          {
            fingerprint: 'D4',
            alias: 'Pixel 9',
            kind: 'mobile',
            model: 'Google',
            trusted: false,
            fuselane: false,
          },
        ]
  if (mode === 'one') devices.splice(1)
  const view: NearbyView = {
    on: false,
    me: "Arsh's MacBook Pro",
    everyoneFor: null,
    devices,
    trusted: [
      { fingerprint: 'A1', alias: "Maya's MacBook Air", since: '2026-10-02' },
      { fingerprint: 'B2', alias: 'STUDIO-PC', since: '2026-09-19' },
    ],
    transfers: [],
    request: null,
    problem: null,
    phone: null,
    syncs: [],
  }
  const drops = new Set<(e: FileDrop) => void>()
  let everyoneUntil = 0
  let next = 1
  let seq = 1
  /** The fields every transfer carries that only batches fill in. */
  const plain = () => ({
    seq: seq++,
    batch: null,
    batchIndex: 0,
    batchFiles: 0,
    batchBytes: 0,
    peer: null as string | null,
    group: null as string | null,
    at: Date.now(),
  })
  const clone = (): NearbyView => structuredClone(view)
  const send = () => {
    view.everyoneFor =
      everyoneUntil > Date.now() ? Math.ceil((everyoneUntil - Date.now()) / 1000) : null
    emit()({ type: 'nearby', view: clone() })
  }

  function progress(t: NearbyTransfer, step: number, onDone: () => void) {
    const timer = setInterval(() => {
      if (t.state === 'cancelled') return clearInterval(timer)
      t.done = Math.min(t.size, t.done + step)
      if (t.done >= t.size) {
        t.state = 'done'
        clearInterval(timer)
        onDone()
      }
      send()
    }, 200)
  }

  let link = 1
  /** How many sends to phones to refuse (a test hook). */
  let refuse = 0
  const url = () => `http://192.168.1.24:7380/p/7f3c9a${link}`
  const phones = (): PhoneDevice[] => [
    { id: 'ph-1', name: "Arsh's iPhone", kind: 'phone', model: 'iPhone', left: null, maybe: null },
    {
      id: 'ph-2',
      name: 'Android phone',
      kind: 'phone',
      model: 'Android phone',
      left: null,
      maybe: null,
    },
    { id: 'ph-3', name: "Kabir's iPad", kind: 'tablet', model: 'iPad', left: 340, maybe: null },
  ]
  const gone = () =>
    err(
      'phone-gone',
      "That phone isn't connected anymore.",
      'Open the page on the phone again, or scan the code.',
    )
  function targets(to: string | null): PhoneDevice[] {
    if (!view.phone)
      throw err(
        'nearby-phone',
        'The phone page is off.',
        'Turn it on and scan the code with the phone first.',
      )
    if (refuse > 0) {
      refuse--
      throw gone()
    }
    const all = view.phone.phones.filter((p) => p.left === null && (to === null || p.id === to))
    if (!all.length && to !== null) throw gone()
    if (!all.length)
      throw err(
        'phone-gone',
        'No phone is connected.',
        'Open the page on the phone again, or scan the code.',
      )
    return all
  }
  function phoneText(id: string, text: string) {
    view.transfers.unshift({
      id: `text-in-${next++}`,
      direction: 'in',
      ...plain(),
      peer: id,
      device: view.phone?.phones.find((p) => p.id === id)?.name ?? 'A phone (browser)',
      name: text.split('\n')[0]!.slice(0, 80),
      size: text.length,
      done: text.length,
      state: 'done',
      error: null,
      path: null,
      text,
    })
  }

  const methods = {
    nearbyStart: async () => {
      if (!view.on) {
        view.on = true
        setInterval(send, 1000)
        if (mode === 'text')
          setTimeout(() => {
            view.request = {
              id: next++,
              alias: 'STUDIO-PC',
              kind: 'desktop',
              model: 'Fuselane (windows)',
              files: ['message.txt'],
              total: 22,
              verified: true,
              text: 'ssh studio@192.168.1.9',
            }
            send()
          }, 600)
        if (mode === 'request')
          setTimeout(() => {
            view.request = {
              id: next++,
              alias: "Ravi's ThinkPad",
              kind: 'desktop',
              model: 'Fuselane (linux)',
              files: ['Holiday video.mov'],
              total: 2.4 * 1024 * MB,
              verified: true,
              text: null,
            }
            send()
          }, 600)
      }
      send()
      return clone()
    },
    nearbyState: async () => clone(),
    nearbySetEveryone: async (on: boolean) => {
      everyoneUntil = on ? Date.now() + EVERYONE_SECONDS * 1000 : 0
      send()
      return clone()
    },
    nearbyPick: async () =>
      params.get('pick') === 'cancel' ? [] : ['/Users/demo/Movies/Holiday video.mov'],
    nearbySend: async (fingerprint: string, paths: string[]) => {
      const d = devices.find((x) => x.fingerprint === fingerprint)
      if (!d)
        throw err(
          'nearby-gone',
          "That device isn't on the network anymore.",
          'Ask them to open Fuselane or LocalSend, then try again.',
        )
      if (!paths.length) throw err('send-missing', 'Pick at least one file to send.', null)
      const t: NearbyTransfer = {
        id: `out-${next++}`,
        direction: 'out',
        ...plain(),
        peer: d.fingerprint,
        device: d.alias,
        name: paths.length === 1 ? (paths[0]?.split('/').pop() ?? '') : `${paths.length} files`,
        size: 2.4 * 1024 * MB,
        done: 0,
        state: 'asking',
        error: null,
        path: paths.length === 1 ? (paths[0] ?? null) : null,
        text: null,
      }
      view.transfers.unshift(t)
      send()
      setTimeout(
        () => {
          if (t.state !== 'asking') return
          if (mode === 'decline' && !d.trusted) {
            t.state = 'declined'
            return send()
          }
          t.state = 'sending'
          progress(t, 0.06 * t.size, () => {})
        },
        d.trusted ? 300 : 1200,
      )
      return clone()
    },
    nearbySyncAdd: async (folder: string, fingerprint: string) => {
      const t = view.trusted.find((x) => x.fingerprint === fingerprint)
      if (!t)
        throw err(
          'sync-trust',
          'Folders are kept in sync only with trusted computers.',
          'Send that computer a file and tick Trust when it asks, then try again.',
        )
      const id = next++
      const name = folder.split('/').pop() ?? folder
      view.syncs.push({
        id,
        folder,
        name,
        device: t.alias,
        state: 'sending',
        files: 128,
        pending: 128,
        note: null,
      })
      send()
      setTimeout(() => {
        const s = view.syncs.find((x) => x.id === id)
        if (s) Object.assign(s, { state: 'up-to-date', pending: 0 })
        send()
      }, 1500)
      return clone()
    },
    nearbySyncRemove: async (id: number) => {
      view.syncs = view.syncs.filter((s) => s.id !== id)
      send()
      return clone()
    },
    nearbySendText: async (fingerprint: string, text: string | null) => {
      const d = devices.find((x) => x.fingerprint === fingerprint)
      if (!d) throw err('nearby-gone', "That device isn't on the network anymore.", null)
      const body = text ?? 'https://releases.example.org/26.04/ubuntu-26.04-desktop-amd64.iso'
      // Tests: a message that fails a moment later.
      if (body.startsWith('fail:')) {
        await new Promise((r) => setTimeout(r, 600))
        throw err('nearby-gone', "That device isn't on the network anymore.", null)
      }
      if (!body.trim())
        throw err('nothing-to-send', "There's no text to send. Copy something first.", null)
      view.transfers.unshift({
        id: `text-${next++}`,
        direction: 'out',
        ...plain(),
        peer: d.fingerprint,
        device: d.alias,
        name: body.split('\n')[0]!.slice(0, 80),
        size: body.length,
        done: body.length,
        state: 'done',
        error: null,
        path: null,
        text: body,
      })
      send()
      return clone()
    },
    nearbyAnswer: async (id: number, accept: boolean, trust: boolean) => {
      const r = view.request
      if (!r || r.id !== id) throw err('nearby-gone', 'That request has ended.', null)
      view.request = null
      if (accept && r.text !== null) {
        view.transfers.unshift({
          id: `text-in-${next++}`,
          direction: 'in',
          ...plain(),
          peer: devices.find((x) => x.alias === r.alias)?.fingerprint ?? null,
          device: r.alias,
          name: r.text.split('\n')[0]!.slice(0, 80),
          size: r.text.length,
          done: r.text.length,
          state: 'done',
          error: null,
          path: null,
          text: r.text,
        })
      } else if (accept) {
        if (trust) {
          view.trusted.push({ fingerprint: 'C3', alias: r.alias, since: '2026-10-09' })
          const d = devices.find((x) => x.alias === r.alias)
          if (d) d.trusted = true
        }
        const t: NearbyTransfer = {
          id: `in-${next++}`,
          direction: 'in',
          ...plain(),
          peer: devices.find((x) => x.alias === r.alias)?.fingerprint ?? null,
          device: r.alias,
          name: r.files.length === 1 ? (r.files[0] ?? '') : `${r.files.length} files`,
          size: r.total,
          done: 0,
          state: 'receiving',
          error: null,
          path: null,
          text: null,
        }
        view.transfers.unshift(t)
        progress(t, 0.08 * t.size, () => {
          t.path = `/Users/demo/Downloads/${t.name}`
        })
      }
      send()
      return clone()
    },
    nearbyForget: async (fingerprint: string) => {
      view.trusted = view.trusted.filter((t) => t.fingerprint !== fingerprint)
      for (const d of devices) if (d.fingerprint === fingerprint) d.trusted = false
      send()
      return clone()
    },
    nearbyCancel: async (id: string) => {
      for (const t of view.transfers) {
        if (t.id !== id && t.batch !== id) continue
        if (t.state === 'asking' || t.state === 'sending' || t.state === 'receiving') {
          t.state = 'cancelled'
        }
      }
      send()
    },
    nearbyClear: async (id: string) => {
      view.transfers = view.transfers.filter((t) => t.id !== id && t.batch !== id)
      send()
      return clone()
    },
    nearbyReveal: async () => {},
    nearbyView: async (id: string) => {
      ;(window as unknown as { __demoViewed?: string }).__demoViewed = id
    },
    nearbyFileUrl: (id: string) =>
      `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="40"><rect width="64" height="40" fill="hsl(${(id.length * 47 + id.charCodeAt(id.length - 1) * 31) % 360} 45% 55%)"/></svg>`)}`,
    onFileDrop: (cb: (e: FileDrop) => void) => {
      // Tests stand in for the OS dragging files over the window.
      drops.add(cb)
      ;(window as unknown as { __demoFileDrop?: (e: FileDrop) => void }).__demoFileDrop = (e) => {
        for (const f of drops) f(e)
      }
      return () => drops.delete(cb)
    },
    /** Test hook: a phone sends `n` files as one selection (batch `id`). */
    phoneBatch: (id: string, n: number, mb: number) => {
      const start = seq
      for (let i = 0; i < n; i++)
        view.transfers.push({
          id: `${id}-${i}`,
          direction: 'in',
          device: view.phone?.phones.find((p) => p.id === 'ph-1')?.name ?? 'A phone (browser)',
          name: `IMG_${String(i + 1).padStart(4, '0')}.jpg`,
          size: mb * MB,
          done: i < n / 2 ? mb * MB : 0,
          state: i < n / 2 ? 'done' : 'receiving',
          error: null,
          path: i < n / 2 ? `/Users/demo/Downloads/IMG_${i + 1}.jpg` : null,
          text: null,
          seq: start + i,
          batch: id,
          batchIndex: i,
          batchFiles: n,
          batchBytes: n * mb * MB,
          peer: 'ph-1',
          group: null,
          at: Date.now(),
        })
      seq = start + n
      send()
    },
    nearbyPhone: async (on: boolean) => {
      if (on && view.phone) return clone()
      link = 1
      view.phone = on
        ? { url: url(), qr: DEMO_QR, phones: mode === 'phones' ? phones() : [] }
        : null
      if (!on)
        for (const t of view.transfers)
          if (t.peer?.startsWith('ph-') && t.state === 'asking') t.state = 'cancelled'
      if (on && mode === 'phones') {
        phoneText('ph-1', 'Which file is the final one?')
        phoneText('ph-1', 'https://maps.example.org/meet-here?at=6pm')
      }
      send()
      return clone()
    },
    nearbyPhoneSend: async (to: string | null, paths: string[]) => {
      if (!paths.length) throw err('send-missing', 'Pick at least one file to send.', null)
      const all = targets(to)
      for (const p of paths) {
        const group = to === null ? `all-${next++}` : null
        for (const x of all) {
          const row: NearbyTransfer = {
            id: `offer-${next++}`,
            direction: 'out',
            ...plain(),
            peer: x.id,
            group,
            device: x.name,
            name: p.split('/').pop() ?? p,
            size: 212 * 1024,
            done: 0,
            state: 'asking',
            error: null,
            path: p,
            text: null,
          }
          view.transfers.unshift(row)
          // The first phone saves what it's sent.
          if (x.id === 'ph-1')
            setTimeout(() => {
              if (row.state !== 'asking') return
              row.state = 'done'
              row.done = row.size
              send()
            }, 900)
        }
      }
      send()
      return clone()
    },
    nearbyPhoneText: async (to: string | null, text: string) => {
      const all = targets(to)
      if (!text.trim())
        throw err('send-text-empty', "There's no text to send.", 'Type some, or copy some first.')
      const group = to === null ? `all-${next++}` : null
      for (const x of all)
        view.transfers.unshift({
          id: `say-${next++}`,
          direction: 'out',
          ...plain(),
          peer: x.id,
          group,
          device: x.name,
          name: text.split('\n')[0]!.slice(0, 80),
          size: text.length,
          done: text.length,
          state: 'done',
          error: null,
          path: null,
          text,
        })
      send()
      return clone()
    },
    nearbyPhoneRename: async (id: string, name: string) => {
      const x = view.phone?.phones.find((p) => p.id === id)
      if (!x) throw gone()
      if (!name.trim())
        throw err('phone-name', "That name can't be used.", 'Type a name with letters or numbers.')
      x.name = name.trim()
      for (const t of view.transfers) if (t.peer === id) t.device = x.name
      send()
      return clone()
    },
    nearbyPhoneSame: async (id: string, old: string, same: boolean) => {
      const x = view.phone?.phones.find((p) => p.id === id)
      const o = view.phone?.phones.find((p) => p.id === old)
      if (!x || !o || x.maybe !== old) throw gone()
      x.maybe = null
      if (same && view.phone) {
        x.name = o.name
        view.phone.phones = view.phone.phones.filter((p) => p.id !== old)
        for (const t of view.transfers)
          if (t.peer === old) Object.assign(t, { peer: id, device: x.name })
      }
      send()
      return clone()
    },
    nearbyPhoneRemove: async (id: string) => {
      if (!view.phone?.phones.some((p) => p.id === id)) throw gone()
      view.phone.phones = view.phone.phones.filter((p) => p.id !== id)
      link++
      view.phone.url = url()
      for (const t of view.transfers)
        if (t.peer === id && t.state === 'asking') t.state = 'cancelled'
      send()
      return clone()
    },
  }
  /** Test hook: a phone sends text. */
  ;(window as unknown as { __demoPhoneText?: unknown }).__demoPhoneText = (
    id: string,
    x: string,
  ) => {
    phoneText(id, x)
    send()
  }
  ;(window as unknown as { __demoPhoneRefuse?: unknown }).__demoPhoneRefuse = (n: number) => {
    refuse = n
  }
  /** Test hook: a new phone scans the code. */
  ;(window as unknown as { __demoPhoneJoins?: unknown }).__demoPhoneJoins = (id: string) => {
    view.phone?.phones.push({
      id,
      name: 'iPhone',
      kind: 'phone',
      model: 'iPhone',
      left: null,
      maybe: null,
    })
    send()
  }
  /** Test hook: files arrived from STUDIO-PC. */
  ;(window as unknown as { __demoReceived?: unknown }).__demoReceived = (names: string[]) => {
    const ids: Record<string, string> = {}
    ;(window as unknown as { __demoIds?: unknown }).__demoIds = ids
    for (const name of names)
      view.transfers.unshift({
        id: (ids[name] = `got-${next++}`),
        direction: 'in',
        ...plain(),
        peer: 'B2',
        device: 'STUDIO-PC',
        name,
        size: 120 * 1024,
        done: 120 * 1024,
        state: 'done',
        error: null,
        path: `/Users/demo/Downloads/${name}`,
        text: null,
      })
    send()
  }
  /** Test hook: a phone may be one that left. */
  ;(window as unknown as { __demoPhoneMaybe?: unknown }).__demoPhoneMaybe = (
    id: string,
    old: string,
  ) => {
    const x = view.phone?.phones.find((p) => p.id === id)
    if (x) x.maybe = old
    send()
  }
  /** Test hook: a phone leaves (seconds ago) or comes back (null). */
  ;(window as unknown as { __demoPhoneLeft?: unknown }).__demoPhoneLeft = (
    id: string,
    left: number | null,
  ) => {
    const x = view.phone?.phones.find((p) => p.id === id)
    if (x) x.left = left
    send()
  }
  ;(window as unknown as { __demoPhoneBatch?: unknown }).__demoPhoneBatch = methods.phoneBatch
  return { methods, send }
}
