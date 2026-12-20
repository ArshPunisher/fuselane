// Demo engine for the browser (pnpm dev, Playwright, contact sheets). It mimics the
// real service's behaviour and messages closely enough to exercise every UI state,
// and the UI labels it "Demo data" so it is never mistaken for real transfers.
//
// URL parameters: empty=1 (no sample jobs), speed=N (time multiplier),
// seed=N, freeze=SECONDS (advance to that instant, then stop: for screenshots),
// drop=0 (the phone never drops out), portal=en0 (that network shows a sign-in page),
// throttle=1 (the phone is benched as throttled), throttle=back (and came back),
// proxytrouble=1 (Wi-Fi's proxy turns down the login).
import type { Backend } from './backend'
import type { View } from './store'
import { createDemoTorrents } from './demoTorrents'
import { createDemoSends } from './demoSends'
import { createDemoNearby, DEMO_QR } from './demoNearby'
import type {
  WatchView,
  TetherKitView,
  HelperId,
  FeedView,
  RemoteView,
  AllowanceView,
  Automation,
  AutomationView,
  BatchResult,
  JobStatus,
  JobView,
  LimitsView,
  Live,
  LiveNet,
  NetCheckView,
  SpeedLive,
  NetPref,
  NetView,
  PreviewView,
  ProxyPref,
  ProxyRequest,
  ReportView,
  UiError,
  UiEvent,
  BrowserView,
  HandoffView,
} from './types'

const MB = 1024 * 1024
const TICKS = 180

function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
}

const NETWORKS: NetView[] = [
  {
    name: 'en0',
    label: 'Wi-Fi',
    kind: 'wifi',
    usable: true,
    addrs: ['192.168.1.24'],
    reach: 'online',
  },
  {
    name: 'en7',
    label: 'iPhone USB',
    kind: 'tether',
    usable: true,
    addrs: ['172.20.10.2'],
    reach: 'online',
  },
  {
    name: 'en5',
    label: 'Ethernet',
    kind: 'ethernet',
    usable: true,
    addrs: ['10.0.0.31'],
    reach: 'online',
  },
  { name: 'utun4', label: 'utun4', kind: 'vpn', usable: false, addrs: ['100.64.0.7'], reach: null },
]
const BASE_RATE = [7.4 * MB, 3.2 * MB, 10.8 * MB]

interface SimJob extends JobView {
  fill: Float32Array
  owner: Int8Array
  inflight: number[]
  bytes: number[]
  /** Seconds spent running, for the "what each network saved" report. */
  ran: number
}

function err(code: string, message: string, hint: string | null): UiError {
  return { code, message, hint }
}

/** The same checks and words as service/proxy.rs. */
function checkProxy(
  req: ProxyRequest,
  saved: ProxyPref | null,
  savedPassword: string | null,
): { pref: ProxyPref; password: string | null } {
  const bad = (message: string, hint: string) => err('bad-proxy', message, hint)
  const raw = req.host.trim()
  if (!raw)
    throw bad(
      "Enter the proxy's name or address.",
      'For example proxy.example.com or 192.168.1.10.',
    )
  if (raw.includes('://'))
    throw bad(
      "Enter just the proxy's name or address.",
      'Leave out http:// or socks5://; choose the type above instead.',
    )
  const bare = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw
  const ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(bare)
  const ipv6 = bare.includes(':') && /^[0-9a-f:.]+$/i.test(bare)
  let host: string
  if (ipv4 || ipv6) {
    if (bare === '0.0.0.0' || bare === '::' || /^2(2[4-9]|3\d)\./.test(bare))
      throw bad(
        "That address can't be a proxy.",
        'Use the address of the computer that runs the proxy.',
      )
    host = bare.toLowerCase()
  } else {
    if (raw.includes(':'))
      throw bad(
        'Put the port in the Port box, not after the name.',
        'For example proxy.example.com, and 8080 as the port.',
      )
    const labels = raw.replace(/\.$/, '').split('.')
    const ok =
      raw.length <= 253 && labels.every((l) => /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/i.test(l))
    if (!ok)
      throw bad(
        "That isn't a valid proxy name.",
        'Use letters, numbers, dots and dashes, like proxy.example.com.',
      )
    host = raw.replace(/\.$/, '').toLowerCase()
  }
  if (!Number.isInteger(req.port) || req.port < 1 || req.port > 65535)
    throw bad(
      "That port isn't valid.",
      'Ports go from 1 to 65535; proxies often use 8080, 3128 or 1080.',
    )
  const username = req.username?.trim() || null
  if (username && req.kind === 'http' && username.includes(':'))
    throw bad(
      "An HTTP proxy's username can't contain a colon.",
      'Check the username your proxy gave you.',
    )
  let password: string | null
  if (req.password === undefined)
    password = username ? (saved?.hasPassword ? savedPassword : null) : null
  else password = req.password === '' ? null : req.password
  if (password && !username)
    throw bad(
      'Add the username that goes with the password.',
      "Or clear the password if the proxy doesn't need one.",
    )
  if (password && password.length > 255)
    throw bad("That password isn't valid.", 'Use up to 255 characters, without control characters.')
  return {
    pref: { kind: req.kind, host, port: req.port, username, hasPassword: !!password },
    password,
  }
}

function nameFromUrl(url: URL): string {
  const seg = url.pathname.split('/').filter(Boolean).pop()
  try {
    return seg ? decodeURIComponent(seg) : url.hostname
  } catch {
    return seg ?? url.hostname
  }
}

/** As groups.rs: "3 files from example.org", or "3 downloads" from several sites. */
function groupName(links: string[]): string {
  const hosts = links.map((l) => {
    try {
      return new URL(l).host
    } catch {
      return ''
    }
  })
  const same = hosts.every((h) => h && h === hosts[0])
  return same ? `${links.length} files from ${hosts[0]}` : `${links.length} downloads`
}

/** The same estimate as savings.rs: without network k, T × bytes_k / (total − bytes_k) more. */
function savings(secs: number, nets: [string, number][]): ReportView {
  const total = nets.reduce((a, [, b]) => a + b, 0)
  return {
    secs,
    nets: nets.map(([label, bytes]) => ({
      label,
      bytes,
      savedSecs: secs >= 3 && total > bytes ? (secs * bytes) / (total - bytes) : null,
    })),
  }
}

export function createDemoBackend(params: URLSearchParams): Backend {
  const random = rng(Number(params.get('seed') ?? 7))
  const speed = Math.max(0.1, Math.min(50, Number(params.get('speed') ?? 1)))
  const drops = params.get('drop') !== '0'
  const freeze = params.has('freeze') ? Number(params.get('freeze')) : null
  const jobs: SimJob[] = []
  let nextId = 1
  let clock = 0
  let updateCancelled = false
  let listener: ((e: UiEvent) => void) | null = null
  // The demo's helpers (?ytdlp=0 / offline): fetched on the first video lookup.
  let toolsFetched = false
  const torrents = createDemoTorrents(params, () => (e) => listener?.(e))
  const sends = createDemoSends(params, () => (e) => listener?.(e))
  const nearby = createDemoNearby(params, () => (e) => listener?.(e))
  let limits: LimitsView = { global: 0, networks: [], slow: false, slowRate: 1024 * 1024 }
  let prefs: NetPref[] = []
  // Proxy passwords stay here, as in the service; the window only sees hasPassword.
  const proxyPasswords = new Map<string, string>()
  let perNetDns = false
  const throttle = params.get('throttle')
  const proxyTrouble = params.get('proxytrouble') === '1'
  // Like a Linux machine without a Secret Service: passwords stay in the settings.
  const noKeychain = params.get('nokeychain') === '1'
  // ?flatpak=1: the app as a Flatpak (no in-app updates, no sleep or shut down, no extension).
  const flatpak = params.get('flatpak') === '1'
  // ?store=1: the app from the Microsoft Store (no in-app updates, no videos from pages,
  // no start at login, no extension).
  const msStore = params.get('store') === '1'
  let allowances: AllowanceView[] = NETWORKS.filter((n) => n.usable).map((n) => ({
    name: n.name,
    allowance: n.name === 'en7' && params.get('allowance') === 'reached' ? 5 * 1024 ** 3 : null,
    resetDay: 1,
    used: n.name === 'en7' ? 5.2 * 1024 ** 3 : 0,
    resetsOn: '2026-11-01',
    reached: n.name === 'en7' && params.get('allowance') === 'reached',
  }))

  const now = () => Math.floor(Date.now() / 1000)

  function make(
    name: string,
    total: number,
    status: JobStatus,
    done = 0,
    error: string | null = null,
    errorAction: JobView['errorAction'] = null,
  ): SimJob {
    const fill = new Float32Array(TICKS)
    const full = Math.floor(done * TICKS)
    for (let i = 0; i < full; i++) fill[i] = 1
    const owner = new Int8Array(TICKS).fill(-1)
    for (let i = 0; i < full; i++) owner[i] = i % 3
    const job: SimJob = {
      id: nextId++,
      url: `https://downloads.example.org/files/${encodeURIComponent(name)}`,
      name,
      dir: '~/Downloads',
      status,
      resumable: status === 'paused' || status === 'failed',
      written: Math.round(total * done),
      total,
      error,
      errorAction,
      finalPath: status === 'completed' ? `~/Downloads/${name}` : null,
      createdAt: now() - (100 - nextId) * 60,
      position: nextId,
      verify: false,
      speedLimit: 0,
      retryIn: status === 'failed' && errorAction === 'retry' ? 95 : null,
      startAt: null,
      mirrors: [],
      mirrorNotes: [],
      networkNotes: [],
      focused: false,
      checksumFrom: null,
      verified: false,
      report: null,
      readyBy: null,
      readyState: null,
      groupId: null,
      groupName: null,
      pausing: false,
      missing: false,
      sound: null,
      arriving: null,
      fill,
      owner,
      inflight: [-1, -1, -1],
      bytes: [0, 0, 0],
      ran: 0,
    }
    jobs.unshift(job)
    return job
  }

  // many=N adds N finished downloads with awkward names (stress tests).
  const many = Math.min(5000, Number(params.get('many') ?? 0))
  const awkward = [
    'a'.repeat(240) + '.bin',
    'تقرير-السنة-المالية-٢٠٢٦.pdf',
    '📦 release (final) [v2] {copy}.zip',
    'no-extension',
    '.hidden',
    'zero-bytes.txt',
  ]
  for (let i = 0; i < many; i++) {
    const name = awkward[i % awkward.length] ?? 'file'
    const j = make(
      `${i}-${name}`,
      name === 'zero-bytes.txt' ? 0 : (i % 7) * 13 * MB,
      i % 9 === 0 ? 'failed' : 'completed',
      1,
      i % 9 === 0 ? "The server answered with status 500, so the download couldn't start." : null,
    )
    if (i % 11 === 0) j.total = null
  }

  if (params.get('empty') !== '1') {
    Object.assign(make('Blender-5.1-macos-arm64.dmg', 412 * MB, 'completed', 1), {
      verify: true,
      verified: true,
      checksumFrom: 'SHA256SUMS',
      // 30 s over three networks: what each one saved, as the app works it out.
      report: savings(30, [
        ['Wi-Fi', 152 * MB],
        ['iPhone USB', 66 * MB],
        ['Ethernet', 194 * MB],
      ]),
    })
    make(
      'nightly-build-2026-10-07.zip',
      96 * MB,
      'failed',
      0.21,
      'This link stopped working (the server said 403). Get a fresh link to the same file and try again.',
      'fix-link',
    )
    make(
      'mirror-snapshot-2026-10.tar',
      640 * MB,
      'failed-final',
      0.55,
      'The file on the server changed during the download, so it was stopped to avoid a mixed file. Start it again.',
      'start-over',
    )
    make('dataset-shard-0042.tar.zst', 2.4 * 1024 * MB, 'paused', 0.38)
    // ?arriving=1: one handed over from another computer, its bytes coming (C2).
    if (params.get('arriving') === '1') {
      const a = make('fedora-44-workstation.iso', 2.2 * 1024 * MB, 'running', 0)
      a.arriving = { from: "Arsh's MacBook", done: 0, total: 1.4 * 1024 * MB, state: 'arriving' }
      const tick = setInterval(() => {
        const v = a.arriving
        if (!v) return clearInterval(tick)
        v.done = Math.min(v.total, v.done + 160 * MB)
        if (v.done >= v.total) {
          v.state = 'arrived'
          clearInterval(tick)
        }
        emitJobs()
      }, 300)
    }
    // ?queued=1: one waiting for a free slot (A5).
    if (params.get('queued') === '1')
      make('fedora-44-workstation.iso', 2.2 * 1024 * MB, 'queued', 0)
    if (params.get('offline') === '1') {
      make(
        'podcast-episode-212.mp3',
        80 * MB,
        'failed',
        0.4,
        'Every network failed. Last problem: no network could reach the server.',
        'retry',
      )
    }
    if (params.get('allowance') === 'reached') {
      make(
        'conference-talk-4k.mp4',
        1.8 * 1024 * MB,
        'paused',
        0.62,
        'Paused: every network reached its data allowance. It continues after the allowance resets, or raise it in Networks.',
        'allowance',
      )
    }
    const ubuntu = make('ubuntu-26.04-desktop-amd64.iso', 1.1 * 1024 * MB, 'running', 0)
    // What the engine reports when the phone is throttled, or a proxy refuses a login.
    if (throttle === '1')
      ubuntu.networkNotes = [
        { name: 'en7', kind: 'slow', rate: 8 * 1024, best: 3.1 * MB, message: null },
      ]
    if (throttle === 'back')
      ubuntu.networkNotes = [
        { name: 'en7', kind: 'back', rate: 1.2 * MB, best: null, message: null },
      ]
    if (proxyTrouble)
      ubuntu.networkNotes = [
        ...ubuntu.networkNotes,
        {
          name: 'en0',
          kind: 'trouble',
          rate: null,
          best: null,
          message:
            "Wi-Fi's proxy at proxy.office.lan:3128 turned down the username and password. Check them in Networks, under Proxy.",
        },
      ]
  }

  const view = (j: SimJob): JobView => {
    const { fill: _f, owner: _o, inflight: _i, bytes: _b, ran: _r, ...rest } = j
    // ?missing=1: finished files were moved or deleted since.
    const v = { ...rest, missing: j.status === 'completed' && params.get('missing') === '1' }
    // A video getting its sound, or being joined, isn't done yet (B5).
    if (v.sound === 'getting' || v.sound === 'joining') return { ...v, status: 'running' as const }
    if (v.sound === 'missing')
      return {
        ...v,
        status: 'failed-final' as const,
        error: 'The sound part is gone, so this video has no sound yet.',
        errorAction: 'no-sound' as const,
      }
    return v
  }
  const emitJobs = () => listener?.({ type: 'jobs', jobs: jobs.map(view) })

  function laneUp(lane: number, t: number) {
    // Benched as throttled (resting, not down) or stopped by its proxy: no work.
    if (resting(lane)) return false
    if (proxyTrouble && lane === 0) return false
    // The phone drops out for a few seconds to show recovery.
    return !(drops && lane === 1 && t % 40 > 14 && t % 40 < 20)
  }

  /** The phone rests while benched as throttled: alive, but given no work. */
  function resting(lane: number) {
    return throttle === '1' && lane === 1
  }

  function wobble(seed: number, t: number) {
    let v = 0
    for (let i = 1; i <= 3; i++) v += Math.sin(t * (0.6 * i + seed * 0.13) + seed * 1.7) / (i * 1.8)
    return v
  }

  function nextTick(j: SimJob) {
    for (let i = 0; i < TICKS; i++) if (j.fill[i]! < 1 && !j.inflight.includes(i)) return i
    return -1
  }

  function step(dt: number) {
    clock += dt
    const running = jobs.filter((j) => j.status === 'running')
    for (const j of running) {
      const total = j.total ?? 1
      const perTick = total / TICKS
      const share = 1 / Math.max(1, running.length)
      const cap = capFor(j, share)
      j.ran += dt
      BASE_RATE.forEach((base, lane) => {
        if (!laneUp(lane, clock)) {
          j.inflight[lane] = -1
          return
        }
        const r = Math.max(0.2 * MB, base * (1 + 0.22 * wobble(lane + 11, clock))) * share * cap
        if (j.inflight[lane]! < 0) j.inflight[lane] = nextTick(j)
        const tick = j.inflight[lane]!
        if (tick < 0) return
        const add = Math.min(r * dt, (1 - j.fill[tick]!) * perTick)
        j.fill[tick] = Math.min(1, j.fill[tick]! + add / perTick)
        j.bytes[lane] = j.bytes[lane]! + add
        if (j.fill[tick]! >= 1) {
          j.owner[tick] = lane
          j.inflight[lane] = nextTick(j)
        }
      })
      let w = 0
      for (let i = 0; i < TICKS; i++) w += j.fill[i]! * perTick
      j.written = Math.min(total, Math.round(w))
      if (j.fill.every((f) => f >= 1)) {
        j.status = 'completed'
        j.written = total
        j.finalPath = `${j.dir}/${j.name}`
        j.inflight = [-1, -1, -1]
        j.report = savings(
          j.ran,
          j.bytes.map((b, i) => [NETWORKS[i]!.label, b] as [string, number]),
        )
        listener?.({ type: 'live', ...live(j) }) // the final picture, as the engine sends
        if (j.focused) endFocus(j)
        if (withSound.has(j.id)) soundThenJoin(j)
        emitJobs()
      }
    }
  }

  // HD from a video page: the sound comes after the video part, then the two
  // are joined (B5). ?sound=lost: the sound part goes missing instead.
  const withSound = new Set<number>()
  function soundThenJoin(j: SimJob) {
    withSound.delete(j.id)
    j.sound = 'getting'
    setTimeout(() => {
      j.sound = params.get('sound') === 'lost' ? 'missing' : 'joining'
      emitJobs()
      if (j.sound === 'joining')
        setTimeout(() => {
          j.sound = null
          emitJobs()
        }, 700)
    }, 700)
  }

  // "Do this one now": the held downloads carry on when the focused one ends.
  const held = new Set<number>()
  function endFocus(j: SimJob) {
    j.focused = false
    for (const id of held) {
      const h = jobs.find((x) => x.id === id)
      if (h?.status === 'paused') {
        h.status = 'running'
        h.resumable = false
        h.error = null
        h.errorAction = null
      }
    }
    held.clear()
  }

  /** A download's own limit scales every lane down to fit it (wobble included). */
  function capFor(j: SimJob, share: number): number {
    const full = BASE_RATE.reduce((a, b) => a + b, 0) * share * 1.25
    return j.speedLimit > 0 ? Math.min(1, j.speedLimit / full) : 1
  }

  function live(j: SimJob): Live {
    const running = jobs.filter((x) => x.status === 'running').length
    const share = 1 / Math.max(1, running)
    const cap = capFor(j, share)
    const networks: LiveNet[] = BASE_RATE.map((base, lane) => {
      const n = NETWORKS[lane]!
      const up = laneUp(lane, clock)
      return {
        name: n.name,
        label: n.label,
        kind: n.kind,
        bytes: Math.round(j.bytes[lane]!),
        rate: up
          ? Math.max(0.2 * MB, base * (1 + 0.22 * wobble(lane + 11, clock))) * share * cap
          : 0,
        streams: up ? [8, 4, 12][lane]! : resting(lane) ? 4 : 0,
        dead: !up && !resting(lane),
      }
    })
    const ticks: number[] = []
    for (let i = 0; i < TICKS; i++) {
      const holder = j.inflight.indexOf(i)
      ticks.push(Math.round(j.fill[i]! * 100), j.owner[i]! + 1, holder + 1)
    }
    return {
      id: j.id,
      written: j.written,
      total: j.total,
      rate: networks.reduce((a, n) => a + n.rate, 0),
      networks,
      ticks,
      retries: Math.floor(clock / 9),
      hedges: Math.floor(clock / 13),
    }
  }

  function tick() {
    step(0.2 * speed)
    if (torrents.step(0.2 * speed)) torrents.send()
    sends.step(0.2 * speed)
    for (const j of jobs) if (j.status === 'running') listener?.({ type: 'live', ...live(j) })
  }

  const find = (id: number) => {
    const j = jobs.find((x) => x.id === id)
    if (!j)
      throw err('not-found', `There's no download ${id}.`, 'It may have been removed already.')
    return j
  }

  /** Same rules as the service: finished, and (in the demo) never deleted. */
  function finishedFile(id: number) {
    const j = find(id)
    if (j.status !== 'completed') {
      throw err(
        'not-finished',
        "This download hasn't finished yet, so there's no file to show.",
        null,
      )
    }
    if (params.get('missing') === '1') {
      throw err(
        'file-missing',
        `The file is no longer at ${j.finalPath}.`,
        'It may have been moved, renamed or deleted.',
      )
    }
  }

  let maxRunning = 3
  let findSums = true
  const nowSecs = Math.floor(Date.now() / 1000)
  // Browser extension page: ?browsers=none | missing | all (default: one of each state).
  const which = params.get('browsers')
  const demoBrowser = (
    id: string,
    name: string,
    store: BrowserView['store'],
    state: BrowserView['extension'],
    seenAgo: number | null,
    version: string | null,
  ): BrowserView => ({
    id,
    name,
    extension: state,
    connected: state === 'on' && seenAgo !== null && seenAgo < 30 * 86400,
    lastSeen: seenAgo === null ? null : nowSecs - seenAgo,
    version,
    store,
  })
  let browsers: BrowserView[] =
    which === 'none'
      ? []
      : which === 'missing'
        ? [
            demoBrowser('chrome', 'Chrome', 'chrome', 'missing', null, null),
            demoBrowser('edge', 'Microsoft Edge', 'edge', 'missing', null, null),
          ]
        : which === 'all'
          ? [
              demoBrowser('chrome', 'Chrome', 'chrome', 'on', 240, '0.3.0'),
              demoBrowser('edge', 'Microsoft Edge', 'edge', 'on', 3600, '0.3.0'),
              demoBrowser('firefox', 'Firefox', 'firefox', 'on', 7200, '0.3.0'),
            ]
          : [
              demoBrowser('chrome', 'Chrome', 'chrome', 'on', 240, '0.3.0'),
              demoBrowser('edge', 'Microsoft Edge', 'edge', 'missing', null, null),
              demoBrowser('firefox', 'Firefox', 'firefox', 'off', 9 * 86400, '0.2.0'),
            ]
  let handoff: HandoffView = { enabled: true, minBytes: 0 }
  /** What the demo "opened", for tests (the real app starts the browser). */
  const opened: string[] = []
  ;(window as unknown as { __demoBrowserOpens?: string[] }).__demoBrowserOpens = opened
  let watch: WatchView = { on: false, path: '', problem: null, recent: [] }
  // TetherKit (B10.4c): ?tk=intel|old-macos|not-mac|installed|offline picks a case.
  const tkCase = params.get('tk') ?? 'yes'
  let tetherKit: TetherKitView = {
    support: tkCase === 'intel' || tkCase === 'old-macos' || tkCase === 'not-mac' ? tkCase : 'yes',
    installed: tkCase === 'installed',
    theirs: false,
    busy: false,
    done: 0,
    total: 0,
    version: '0.1.5',
  }
  let feeds: FeedView[] = [
    {
      id: 1,
      url: 'https://feeds.example/tech-talk.rss',
      title: 'Tech & Talk',
      include: '',
      exclude: 'trailer',
      every: 60,
      lastCheck: Math.floor(Date.now() / 1000) - 600,
      problem: null,
      added: 12,
      recent: [
        {
          title: 'Episode 43: Wi-Fi 7, honestly',
          url: 'https://cdn.example/ep43.mp3',
          state: 'added',
          note: null,
        },
        {
          title: 'Episode 43 (trailer)',
          url: 'https://cdn.example/t43.mp3',
          state: 'filtered',
          note: null,
        },
        {
          title: 'Episode 42: Bonding networks',
          url: 'https://cdn.example/ep42.mp3',
          state: 'added',
          note: null,
        },
        {
          title: 'Episode 41 (torrent)',
          url: 'magnet:?xt=urn:btih:c9e15763f722f23e98a29decdfae341b98d53056&dn=ep41',
          state: 'torrent',
          note: null,
        },
      ],
      startTorrents: false,
    },
  ]
  let remote = { on: false, lan: false, port: 6800, secret: '9f2c41d07be35a68c1e4f0d2a7b96e13' }
  const remoteView = (): RemoteView => ({
    ...remote,
    urls: [
      `http://127.0.0.1:${remote.port}/jsonrpc`,
      ...(remote.lan ? [`http://192.168.1.24:${remote.port}/jsonrpc`] : []),
    ],
    problem: null,
    phoneUrl:
      remote.on && remote.lan
        ? `http://192.168.1.24:${remote.port}/#secret=${remote.secret}`
        : null,
    phoneQr: remote.on && remote.lan ? DEMO_QR : null,
  })
  let demoStop = () => {}
  const netCheck: NetCheckView = {
    running: false,
    phase: null,
    current: null,
    history: [],
    outages: [
      {
        name: 'en0',
        label: 'Wi-Fi',
        kind: 'offline',
        from: now() - 5 * 3600,
        to: now() - 5 * 3600 + 420,
      },
      {
        name: 'en0',
        label: 'Wi-Fi',
        kind: 'offline',
        from: now() - 26 * 3600,
        to: now() - 26 * 3600 + 95,
      },
    ],
  }
  let nextGroup = 1
  let longMinutes = 5
  const windowPrefs = { startAtLogin: false, closeToTray: false, watchClipboard: false }
  let automation: Automation = {
    schedule: {
      enabled: false,
      start: 60,
      stop: 420,
      days: [true, true, true, true, true, true, true],
    },
    whenDone: 'nothing',
    keepAwake: true,
    sortByType: false,
    nameTaken: 'ask',
    afterDownload: 'nothing',
    lowBattery: 'keep-going',
  }
  const automationView = (): AutomationView => {
    const s = automation.schedule
    const hhmm = (m: number) =>
      `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
    return {
      settings: automation,
      allowedNow: !s.enabled,
      next: s.enabled ? `Starts at ${hhmm(s.start)}.` : null,
    }
  }
  const backend: Backend = {
    demo: true,
    appInfo: async () => {
      // ?infoDelay=ms: the app is slow to say what it is (tests pick a page before it does).
      const delay = Number(params.get('infoDelay') ?? 0)
      if (delay > 0) await new Promise((r) => setTimeout(r, delay))
      return {
        version: '0.0.0',
        defaultDir: '~/Downloads',
        updatedFrom: params.get('updated'),
        flatpak,
        store: msStore,
      }
    },
    openReleaseNotes: async () => {},
    openMaker: async () => void opened.push('maker'),
    listJobs: async () => jobs.map(view),
    listNetworks: async () =>
      NETWORKS.map((n) => ({
        ...n,
        reach: n.name === params.get('portal') ? ('portal' as const) : n.reach,
      })),
    openSignIn: async () => {},
    add: async (raw, dir, options) => {
      const text = raw.trim()
      if (!text)
        throw err('bad-link', 'Paste a link to download.', 'Links start with http:// or https://.')
      if (text.length > 8192)
        throw err(
          'bad-link',
          'That link is too long (over 8 KB).',
          'Copy the link again from its page.',
        )
      let url: URL
      try {
        url = new URL(text)
      } catch {
        throw err(
          'bad-link',
          `"${text.slice(0, 80)}" isn't a valid link.`,
          'Links start with http:// or https://.',
        )
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw err(
          'bad-link',
          `${url.protocol.replace(':', '')}: links aren't supported. Use an http:// or https:// link.`,
          'Links start with http:// or https://.',
        )
      }
      if (!url.hostname)
        throw err('bad-link', 'The link has no host name.', 'Links start with http:// or https://.')
      if (dir && dir.trim() && !dir.trim().startsWith('~') && !dir.trim().startsWith('/')) {
        throw err(
          'folder-missing',
          `The folder "${dir.trim()}" doesn't exist.`,
          'Pick another folder to save into.',
        )
      }
      const sha = options?.sha256?.trim()
      if (sha && !/^[0-9a-fA-F]{64}$/.test(sha))
        throw err(
          'bad-checksum',
          'A SHA-256 is 64 hex digits (0-9, a-f).',
          'Paste the SHA-256 from the download page: 64 letters and digits.',
        )
      const name = options?.name?.trim()
      if (name && name.length > 255)
        throw err(
          'bad-name',
          'That file name is too long (over 255 bytes).',
          'Pick a shorter name.',
        )
      const existing = jobs.find((x) => x.url === url.href)
      if (existing && !options?.allowDuplicate)
        throw err(
          'duplicate',
          `You already added this link (${existing.name}).`,
          'Download it again anyway, or open the one in your list.',
        )
      const j = make(
        name || nameFromUrl(url),
        (180 + random() * 700) * MB,
        options?.later || options?.startAt ? 'paused' : 'running',
      )
      j.startAt = options?.startAt ?? null
      const ms = (options?.mirrors ?? []).map((m) => m.trim()).filter(Boolean)
      for (const m of ms)
        if (!/^https?:\/\//i.test(m))
          throw err(
            'bad-mirror',
            `A mirror link isn't usable: "${m}" isn't a web link.`,
            'Mirrors are http:// or https:// links to the same file.',
          )
      j.mirrors = ms.map((m) => new URL(m).hostname)
      j.url = url.href
      j.verify = Boolean(sha)
      if (dir?.trim()) j.dir = dir.trim()
      emitJobs()
      return j.id
    },
    exportLinks: async () =>
      params.get('pick') === 'cancel' ? null : new Set(jobs.map((j) => j.url)).size,
    importLinks: async () =>
      params.get('pick') === 'cancel'
        ? null
        : backend.addBatch(
            '# Fuselane downloads\nhttps://example.com/one.iso\nhttps://example.com/two.zip',
            null,
            true,
          ),
    addBatch: async (text, dir, later, group) => {
      const found = [...new Set(text.match(/https?:\/\/[^\s"<>]+/gi) ?? [])].map((l) =>
        l.replace(/[.,;)']+$/, ''),
      )
      const links: string[] = []
      for (const l of found) {
        const letters = /\[([a-z])-([a-z])\]/i.exec(l)
        if (letters) {
          const [x, y] = [letters[1]!.charCodeAt(0), letters[2]!.charCodeAt(0)]
          for (let c = Math.min(x, y); c <= Math.max(x, y); c++)
            links.push(l.replace(letters[0], String.fromCharCode(c)))
          continue
        }
        const m = /\[(\d+)-(\d+)\]/.exec(l)
        if (!m) {
          links.push(l)
          continue
        }
        const [a, b] = [Number(m[1]), Number(m[2])]
        if (Math.abs(b - a) >= 1000)
          throw err(
            'too-many',
            'That pattern makes more than 1000 links. Use a smaller range.',
            null,
          )
        const width = m[1]!.startsWith('0') ? m[1]!.length : 0
        for (let n = Math.min(a, b); n <= Math.max(a, b); n++)
          links.push(l.replace(m[0], String(n).padStart(width, '0')))
      }
      if (!links.length)
        throw err(
          'bad-link',
          'There are no http:// or https:// links in that text.',
          'Paste one link per line, or a pattern like https://example.com/part[01-10].zip.',
        )
      const result: BatchResult = { added: [], skipped: [], group: null }
      for (const l of [...new Set(links)]) {
        try {
          result.added.push(await backend.add(l, dir, { later: later ?? false }))
        } catch (e) {
          result.skipped.push({ url: l, reason: (e as UiError).message })
        }
      }
      if (group !== null && group !== undefined && result.added.length >= 2) {
        const name = group.trim() || groupName(links)
        if (name.length > 80) throw err('bad-group-name', 'That group name is too long.', null)
        result.group = nextGroup++
        for (const id of result.added)
          Object.assign(find(id), { groupId: result.group, groupName: name })
        emitJobs()
      }
      return result
    },
    automation: async () => automationView(),
    setAutomation: async (settings) => {
      if (flatpak && (settings.whenDone === 'sleep' || settings.whenDone === 'shut-down'))
        throw err(
          'flatpak-power',
          "The Flatpak version can't put the computer to sleep or shut it down.",
          'Pick Quit or Nothing, or use the .deb or AppImage for this.',
        )
      const s = settings.schedule
      if (s.start < 0 || s.start >= 1440 || s.stop < 0 || s.stop >= 1440)
        throw err('bad-value', 'Times must be between 00:00 and 23:59.', null)
      if (s.enabled && s.start === s.stop)
        throw err(
          'bad-value',
          'The schedule starts and stops at the same time. Pick a stop time after the start.',
          null,
        )
      if (s.enabled && !s.days.some(Boolean))
        throw err('bad-value', 'Pick at least one day for the schedule.', null)
      automation = settings
      return automationView()
    },
    cancelWhenDone: async () => {
      listener?.({ type: 'whenDoneCancelled' })
    },
    windowPrefs: async () => ({ ...windowPrefs }),
    setStartAtLogin: async (on) => {
      if (msStore)
        throw err(
          'autostart-store',
          "The Microsoft Store version can't start at login yet.",
          'Open Fuselane yourself, or use the installer from fuselane.app for this.',
        )
      return (windowPrefs.startAtLogin = on)
    },
    setCloseToTray: async (on) => (windowPrefs.closeToTray = on),
    setWatchClipboard: async (on) => (windowPrefs.watchClipboard = on),
    maxRunning: async () => maxRunning,
    setMaxRunning: async (n) => {
      if (!Number.isInteger(n) || n < 1 || n > 8)
        throw err('bad-value', 'Pick between 1 and 8 downloads at once.', null)
      maxRunning = n
      return n
    },
    setJobLimit: async (id, rate) => {
      if (!Number.isFinite(rate) || rate < 0 || rate > 100 * 1024 * MB)
        throw err(
          'bad-limit',
          'That limit is too high to be a real speed.',
          'Use a speed in KB/s or MB/s, or leave it empty for no limit.',
        )
      find(id).speedLimit = rate
      emitJobs()
    },
    reorder: async (ids) => {
      const rest = jobs.filter((j) => !ids.includes(j.id)).sort((a, b) => a.position - b.position)
      const order = [...ids.map((id) => jobs.find((j) => j.id === id)).filter(Boolean), ...rest]
      order.forEach((j, i) => {
        if (j) j.position = i + 1
      })
      emitJobs()
    },
    alreadyHave: async (name, size) => {
      const j = jobs.find(
        (x) =>
          x.status === 'completed' &&
          x.name.toLowerCase() === name.trim().toLowerCase() &&
          size !== null &&
          x.total === size,
      )
      return j
        ? {
            id: j.id,
            name: j.name,
            path: `${j.dir}/${j.name}`,
            size: size!,
            finishedAt: now() - 86400,
          }
        : null
    },
    setReadyBy: async (id, at) => {
      const j = find(id)
      const nowS = Math.floor(Date.now() / 1000)
      if (at !== null && (at <= nowS || at > nowS + 366 * 86400))
        throw err('bad-value', 'Pick a time in the next year.', null)
      j.readyBy = at
      if (at === null) j.readyState = null
      else {
        // As deadline.rs: the remaining bytes at the networks' combined speed.
        const left = (j.total ?? 0) - j.written
        const rate = BASE_RATE.reduce((a, b) => a + b, 0)
        j.readyState = nowS + left / rate > at ? 'at-risk' : 'on-track'
      }
      emitJobs()
    },
    mediaTools: async () =>
      msStore
        ? { ytDlp: null, ffmpeg: null }
        : {
            ytDlp: params.get('ytdlp') && !toolsFetched ? null : '/opt/homebrew/bin/yt-dlp',
            ffmpeg: '/opt/homebrew/bin/ffmpeg',
          },
    mediaInfo: async (url) => {
      if (msStore)
        throw err(
          'videos-store',
          "The Microsoft Store version doesn't include videos from pages.",
          'The installer from fuselane.app does.',
        )
      // ?mediaDelay=ms: yt-dlp taking its time, to see the loader.
      await new Promise((r) => setTimeout(r, Number(params.get('mediaDelay') ?? 300)))
      // ?ytdlp=0: no yt-dlp yet, so Fuselane fetches its helpers first (helpers.rs);
      // ?ytdlp=offline: and that fetch fails (Try again works, as when back online).
      if (params.get('ytdlp') === 'offline' && !toolsFetched) {
        toolsFetched = true
        throw err(
          'tools-download',
          "Fuselane couldn't download yt-dlp, the free tool it uses to read video pages.",
          "Check that this computer is online, then press Try again. It's needed only once.",
        )
      }
      if (params.get('ytdlp') === '0' && !toolsFetched) {
        const total = 108 * MB
        for (let done = 0; done <= total; done += total / 12) {
          listener?.({
            type: 'toolSetup',
            setup: { tools: ['yt-dlp', 'ffmpeg', 'deno'], done, total },
          })
          await new Promise((r) => setTimeout(r, Number(params.get('setupStep') ?? 250)))
        }
        listener?.({ type: 'toolSetup', setup: { tools: [], done: 0, total: 0 } })
        toolsFetched = true
      }
      if (url.includes('nomedia'))
        throw err('no-media', 'No video found there: unsupported URL.', null)
      return {
        title: url.includes('sintel')
          ? 'Sintel - Open Movie by Blender Foundation'
          : 'Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film',
        site: 'Youtube',
        duration: 635,
        hdNeedsFfmpeg: false,
        options: [
          { id: 'v2160', label: '2160p', detail: 'MP4, about 690 MB', size: 723 * MB },
          { id: 'v1080', label: '1080p', detail: 'MP4, about 256 MB', size: 268 * MB },
          { id: 'v720', label: '720p', detail: 'MP4, about 81 MB', size: 85 * MB },
          { id: 'v360', label: '360p', detail: 'MP4, about 29 MB', size: 30 * MB },
          { id: 'a', label: 'Audio only', detail: 'M4A, about 10 MB', size: 10 * MB },
          {
            id: 'mp3',
            label: 'Audio (MP3)',
            detail: 'MP3, plays everywhere, about 10 MB',
            size: 10 * MB,
          },
        ],
      }
    },
    mediaAdd: async (url, option, dir) => {
      const label = option === 'a' || option === 'mp3' ? 'audio' : option.slice(1) + 'p'
      const ext = option === 'mp3' ? 'mp3' : option === 'a' ? 'm4a' : 'mp4'
      const id = await backend.add(url, dir, {
        name: `Big Buck Bunny (${label}).${ext}`,
        allowDuplicate: true,
      })
      // 1080p and up come as video and sound, joined into this one item.
      if (/^v(1080|1440|2160)$/.test(option)) withSound.add(id)
      return [id]
    },
    mediaKeepSilent: async (id) => {
      const j = find(id)
      j.sound = null
      emitJobs()
    },
    mediaGetSound: async (id) => {
      const j = find(id)
      j.sound = 'getting'
      emitJobs()
      setTimeout(() => {
        j.sound = 'joining'
        emitJobs()
        setTimeout(() => {
          j.sound = null
          emitJobs()
        }, 700)
      }, 700)
      return id
    },
    addMetalink: async (url, dir, later) => {
      await new Promise((r) => setTimeout(r, 200))
      const base = url.trim().replace(/[^/]*$/, '')
      return backend.addBatch(
        `${base}fedora-43-x86_64.iso ${base}fedora-43-aarch64.iso`,
        dir,
        later,
        '',
      )
    },
    filesOnPage: async (url) => {
      await new Promise((r) => setTimeout(r, 200))
      let base: URL
      try {
        base = new URL(url.trim())
      } catch {
        throw err('bad-link', "That isn't a valid link.", 'Links start with http:// or https://.')
      }
      if (base.pathname.includes('nofiles'))
        throw err(
          'no-files',
          "That page doesn't link to any files.",
          'Paste the link of the file itself, or a page that lists downloads.',
        )
      const names = [
        'ubuntu-26.04-desktop-amd64.iso',
        'ubuntu-26.04-live-server-amd64.iso',
        'release-notes.pdf',
        'wallpapers.zip',
        'install-guide.pdf',
        'intro-video.mp4',
        'source.tar.gz',
      ]
      return {
        title: 'Ubuntu 26.04 downloads',
        files: names.map((n) => ({ url: new URL(n, base).toString(), name: n })),
      }
    },
    renameGroup: async (id, name) => {
      const n = name.trim()
      if (!n) throw err('bad-group-name', 'Give the group a name.', null)
      if (n.length > 80) throw err('bad-group-name', 'That group name is too long.', null)
      for (const j of jobs) if (j.groupId === id) j.groupName = n
      emitJobs()
    },
    ungroup: async (id) => {
      for (const j of jobs)
        if (j.groupId === id) Object.assign(j, { groupId: null, groupName: null })
      emitJobs()
    },
    pauseGroup: async (id) => {
      for (const j of jobs.filter((x) => x.groupId === id))
        if (j.status === 'running' || j.status === 'queued') await backend.pause(j.id)
    },
    resumeGroup: async (id) => {
      for (const j of jobs.filter((x) => x.groupId === id))
        if (j.resumable) await backend.resume(j.id)
    },
    nearbyHandoff: async (id, fingerprint) => {
      const j = find(id)
      if (j.status !== 'paused' && j.status !== 'failed')
        throw err('not-paused', 'Pause the download first, then send it.', null)
      // One row named after the download, like the app's hand-off; its id back.
      const v = await backend.nearbySend(fingerprint, [`/Users/demo/Downloads/${j.name}`])
      return v.transfers[0]?.id ?? ''
    },
    focus: async (id) => {
      const j = find(id)
      if (j.status === 'completed')
        throw err('not-resumable', "This download can't run, so it can't go first.", null)
      for (const o of jobs) {
        if (o.focused && o.id !== id) o.focused = false
        if (o.id !== id && o.status === 'running') {
          held.add(o.id)
          o.status = 'paused'
          o.resumable = true
          o.inflight = [-1, -1, -1]
          o.error = `Waiting: ${j.name} goes first. This carries on after it.`
          o.errorAction = 'focus'
        }
      }
      j.focused = true
      j.status = 'running'
      j.resumable = false
      j.error = null
      j.errorAction = null
      j.startAt = null
      emitJobs()
    },
    unfocus: async () => {
      const j = jobs.find((x) => x.focused)
      if (j) endFocus(j)
      emitJobs()
    },
    pause: async (id) => {
      held.delete(id)
      const j = find(id)
      const stop = () => {
        j.status = 'paused'
        j.pausing = false
        j.resumable = true
        j.inflight = [-1, -1, -1]
        listener?.({ type: 'live', ...live(j) }) // the final picture, as the engine sends
        emitJobs()
      }
      if (j.status === 'running') {
        // Like the engine: "Pausing…" at once, paused once connections close.
        if (j.pausing) return
        j.pausing = true
        emitJobs()
        setTimeout(stop, 400)
      } else if (j.status === 'queued') {
        stop()
      } else if (j.status !== 'paused') {
        throw err('not-running', "This download isn't running, so there's nothing to pause.", null)
      }
    },
    resume: async (id) => {
      const j = find(id)
      j.startAt = null
      if (j.status === 'running') return
      if (!j.resumable)
        throw err(
          'not-resumable',
          `download ${id} is ${j.status} and can't be resumed. Start it again.`,
          'Add the link again to download it from the start.',
        )
      j.status = 'running'
      j.error = null
      j.resumable = false
      j.retryIn = null
      emitJobs()
    },
    reveal: async (id) => finishedFile(id),
    openFile: async (id) => finishedFile(id),
    preview: async (raw): Promise<PreviewView> => {
      await new Promise((r) => setTimeout(r, 150))
      let url: URL
      try {
        url = new URL(raw.trim())
      } catch {
        throw err(
          'bad-link',
          `"${raw.trim().slice(0, 80)}" isn't a valid link.`,
          'Links start with http:// or https://.',
        )
      }
      if (url.pathname.includes('missing')) {
        throw err(
          'preview-failed',
          "The server says this file doesn't exist (404). Check the link.",
          null,
        )
      }
      const filename = nameFromUrl(url)
      return {
        filename,
        total: url.hostname.includes('unknown')
          ? null
          : (jobs.find((j) => j.name === filename)?.total ?? 734003200),
        splittable: !url.hostname.includes('noranges'),
      }
    },
    pickFolder: async () => (params.get('pick') === 'cancel' ? null : '/Users/demo/Movies'),
    checkUpdate: async () => {
      if (msStore)
        throw err(
          'update-store',
          'Updates come through the Microsoft Store.',
          'Open the Microsoft Store, go to Library and update Fuselane there.',
        )
      if (flatpak)
        throw err(
          'update-flatpak',
          'Updates come through your software centre (Flatpak).',
          'Update Fuselane there, or run flatpak update.',
        )
      if (params.get('update') === 'offline')
        throw err('update-check', "Couldn't check for updates: you're offline.", null)
      return ['1', 'bad', 'slow'].includes(params.get('update') ?? '')
        ? { version: '0.1.0-beta.8', notes: 'Faster resume.', size: 38.6 * MB }
        : null
    },
    installUpdate: async () => {
      // Like the app: progress over the networks, then installing (B8.4).
      const total = 38.6 * MB
      const slow = params.get('update') === 'slow'
      let done = 0
      updateCancelled = false
      while (done < total) {
        await new Promise((r) => setTimeout(r, slow ? 250 : 40))
        if (updateCancelled) throw err('update-cancelled', 'Update cancelled.', null)
        if (params.get('update') === 'bad' && done > total * 0.57)
          throw err(
            'update-failed',
            "Couldn't download the update: every network dropped at 22.0 MB.",
            'Try again. It continues from where it stopped, and your downloads are safe.',
          )
        done = Math.min(total, done + (slow ? 0.6 : 3.1) * MB)
        listener?.({
          type: 'update',
          progress: {
            phase: 'downloading',
            done,
            total,
            rate: slow ? 2.4 * MB : 6.1 * MB,
            networks: 3,
          },
        })
      }
      listener?.({
        type: 'update',
        progress: { phase: 'installing', done: total, total, rate: 0, networks: 0 },
      })
      // The real app restarts here; the demo just stays on "installing".
      await new Promise(() => {})
    },
    cancelUpdate: async () => {
      updateCancelled = true
    },
    // Taken when a download of that name is in the list (the demo has no folder).
    nameTaken: async (_dir, name) => jobs.some((j) => j.name === name.trim()),
    getLimits: async () => structuredClone(limits),
    perNetworkDns: async () => perNetDns,
    findChecksums: async () => findSums,
    extensionBrowsers: async () => structuredClone(browsers),
    extensionOpen: async (browser, page) => {
      if (!browsers.some((b) => b.id === browser)) throw err('invalid', 'Unknown browser.', null)
      opened.push(`${browser}:${page}`)
      // The demo pretends the person added it right away.
      if (page === 'store')
        browsers = browsers.map((b) =>
          b.id === browser ? { ...b, extension: 'on', connected: true, lastSeen: nowSecs } : b,
        )
    },
    handoff: async () => ({ ...handoff }),
    setHandoff: async (h) => {
      if (!Number.isInteger(h.minBytes) || h.minBytes < 0 || h.minBytes > 2 ** 40)
        throw err('invalid', 'That size is too big.', 'Pick a size up to 1 TB.')
      return (handoff = { ...h })
    },
    longMinutes: async () => longMinutes,
    setLongMinutes: async (m) => {
      if (!Number.isInteger(m) || m < 1 || m > 600)
        throw err('bad-value', 'Pick between 1 and 600 minutes.', null)
      return (longMinutes = m)
    },
    setFindChecksums: async (on) => (findSums = on),
    setPerNetworkDns: async (on) => (perNetDns = on),
    allowances: async () =>
      params.get('usage') === 'none'
        ? allowances.map((a) => ({ ...a, used: 0 }))
        : structuredClone(allowances),
    setAllowance: async (req) => {
      const bad = (m: string) =>
        err('bad-allowance', m, 'Use an amount like 5 GB and a reset day from 1 to 28.')
      if (!Number.isInteger(req.resetDay) || req.resetDay < 1 || req.resetDay > 28)
        throw bad('The reset day must be from 1 to 28.')
      if (!Number.isFinite(req.bytes) || req.bytes < 0 || req.bytes > 100 * 1024 ** 4)
        throw bad('That allowance is too big to be real.')
      allowances = allowances.map((a) =>
        a.name === req.name
          ? {
              ...a,
              allowance: req.bytes > 0 ? req.bytes : null,
              resetDay: req.resetDay,
              resetsOn: `2026-11-${String(req.resetDay).padStart(2, '0')}`,
              reached: req.bytes > 0 && a.used >= req.bytes,
            }
          : a,
      )
      return structuredClone(allowances)
    },
    setSlow: async (on) => {
      limits = { ...limits, slow: on }
      return structuredClone(limits)
    },
    networkPrefs: async () => structuredClone(prefs),
    setNetworkPref: async (pref) => {
      const label = pref.label?.trim() || null
      if (label && label.length > 40)
        throw err('bad-network-name', 'That name is too long.', 'Use up to 40 characters.')
      if (
        pref.lane &&
        !['tide', 'volt', 'iris', 'rose', 'mint', 'sky', 'lilac', 'steel'].includes(pref.lane)
      )
        throw err('bad-network-color', "That colour isn't one of Fuselane's network colours.", null)
      // The proxy is kept as saved, whatever the window sends.
      const proxy = prefs.find((p) => p.name === pref.name)?.proxy ?? null
      prefs = prefs.filter((p) => p.name !== pref.name)
      const useFor = pref.useFor ?? 'always'
      if (!['always', 'long', 'never'].includes(useFor))
        throw err('bad-value', "That isn't a way to use a network.", null)
      const hours = pref.hours ?? null
      if (hours && (hours.start === hours.stop || hours.start >= 1440 || hours.stop >= 1440))
        throw err('bad-value', 'Pick a start and a stop time that are different.', null)
      if (label || pref.lane || useFor !== 'always' || hours || proxy)
        prefs.push({ name: pref.name, label, lane: pref.lane, useFor, hours, proxy })
      return structuredClone(prefs)
    },
    setNetworkProxy: async (name, req) => {
      const current = prefs.find((p) => p.name === name)
      const base: NetPref = current ?? {
        name,
        label: null,
        lane: null,
        useFor: 'always',
        hours: null,
        proxy: null,
      }
      let proxy: ProxyPref | null = null
      if (req) {
        const checked = checkProxy(req, current?.proxy ?? null, proxyPasswords.get(name) ?? null)
        proxy = checked.pref
        if (proxy.hasPassword) proxy.passwordIn = noKeychain ? 'settings' : 'keychain'
        if (checked.password) proxyPasswords.set(name, checked.password)
        else proxyPasswords.delete(name)
      } else {
        proxyPasswords.delete(name)
      }
      const next = { ...base, proxy }
      prefs = prefs.filter((p) => p.name !== name)
      if (next.label || next.lane || next.useFor !== 'always' || next.hours || next.proxy)
        prefs.push(next)
      prefs.sort((a, b) => a.name.localeCompare(b.name))
      return structuredClone(prefs)
    },
    checkNetworkProxy: async (name) => {
      const pref = prefs.find((p) => p.name === name)
      const proxy = pref?.proxy
      if (!proxy)
        throw err(
          'no-proxy',
          "There's no proxy set for that network.",
          'Set one first, then check it.',
        )
      const net = NETWORKS.find((n) => n.name === name)
      const label = pref?.label || net?.label || name
      if (!net?.usable)
        throw err(
          'not-connected',
          `${label} isn't connected right now, so its proxy can't be checked.`,
          'Connect it, then check again.',
        )
      await new Promise((r) => setTimeout(r, 500 / speed))
      const at = proxy.host.includes(':')
        ? `[${proxy.host}]:${proxy.port}`
        : `${proxy.host}:${proxy.port}`
      if (proxy.host.endsWith('.invalid'))
        throw err(
          'proxy-not-found',
          `${label}'s proxy, ${proxy.host}, couldn't be found.`,
          'Check its name in Networks, under Proxy.',
        )
      if (proxy.port === 9)
        throw err(
          'proxy-unreachable',
          `${label} couldn't connect to its proxy at ${at} (connection refused).`,
          'Check the address and port, and that the proxy is running.',
        )
      if (proxyPasswords.get(name) === 'wrong')
        throw err(
          'proxy-login-refused',
          `${label}'s proxy at ${at} turned down the username and password.`,
          'Check them in Networks, under Proxy.',
        )
      return `Works: ${label} reaches the internet through this proxy.`
    },
    usageHistory: async () => {
      const labels = { en0: 'Wi-Fi', en7: 'iPhone USB', en5: 'Ethernet' }
      // ?usage=none: nothing counted yet. ?usage=month: a month's total but no
      // day-by-day history (lists from before it was kept).
      if (params.get('usage') === 'none' || params.get('usage') === 'month')
        return { days: [], labels }
      // Thirty days of made-up but believable use: home Wi-Fi most days, the phone
      // on weekends and a busy week. Days are local, like the app's.
      const local = (d: Date) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      const days = Array.from({ length: 30 }, (_, i) => {
        const d = new Date(Date.now() - (29 - i) * 86400_000)
        const weekend = d.getDay() === 0 || d.getDay() === 6
        const wave = Math.sin(i * 1.3) * 0.5 + 1
        return {
          day: local(d),
          nets: {
            en0: Math.round((weekend ? 1.2 : 3.1) * wave * 1024 * MB),
            en7: Math.round((weekend ? 0.9 : 0.15) * wave * 1024 * MB),
            en5: Math.round((weekend ? 0.2 : 2.4) * wave * 1024 * MB),
          },
        }
      })
      return { days, labels }
    },
    // The demo shows the welcome only with ?welcome=1.
    welcomeSeen: async () => params.get('welcome') !== '1',
    setWelcomeSeen: async () => {},
    tetherKitState: async () => structuredClone(tetherKit),
    tetherKitSetup: async () => {
      if (tetherKit.support !== 'yes')
        throw err(
          'tetherkit-no-build',
          'TetherKit has no build for this Mac. It needs a Mac with Apple silicon and macOS 14 or later.',
          'An iPhone works over USB without it, and Android phones from the Pixel 6 on often do too.',
        )
      if (!tetherKit.installed) {
        const total = 2_053_334
        for (const part of [0.2, 0.55, 0.9, 1]) {
          tetherKit = { ...tetherKit, busy: true, done: Math.round(total * part), total }
          await new Promise((r) => setTimeout(r, Number(params.get('tkStep') ?? 220)))
        }
        if (tkCase === 'offline') {
          tetherKit = { ...tetherKit, busy: false, done: 0, total: 0 }
          throw err(
            'tetherkit-download',
            "Fuselane couldn't download TetherKit.",
            "Check that this Mac is online, then press Try again. It's needed only once.",
          )
        }
        tetherKit = { ...tetherKit, busy: false, done: 0, total: 0, installed: true }
      }
      opened.push('tetherkit')
      return structuredClone(tetherKit)
    },
    tetherKitOpen: async () => void opened.push('tetherkit'),
    openHelperProject: async (tool: HelperId) => void opened.push(`project:${tool}`),
    watchState: async () => structuredClone(watch),
    watchSet: async (on: boolean, path: string) => {
      if (on && !path.startsWith('/'))
        throw err(
          'watch-folder',
          'Pick a folder to watch.',
          'Choose an existing folder, such as one your media tool drops files into.',
        )
      watch = { ...watch, on, path: path || watch.path }
      if (on && !watch.recent.length)
        watch.recent = [
          {
            name: 'debian-13.7.0-amd64-netinst.iso.torrent',
            ok: true,
            note: 'Torrent started: debian-13.7.0-amd64-netinst.iso.',
          },
          { name: 'links.txt', ok: true, note: '3 downloads added.' },
          { name: 'old.torrent', ok: false, note: "Not added: That isn't a valid .torrent file." },
        ]
      return structuredClone(watch)
    },
    feedsList: async () => structuredClone(feeds),
    feedsAdd: async (
      url: string,
      include: string,
      exclude: string,
      every: number,
      latest: boolean,
      startTorrents: boolean,
    ) => {
      if (!/^https?:\/\//.test(url.trim()))
        throw err(
          'bad-link',
          "Paste the feed's address.",
          'Feed addresses start with http:// or https:// and often end in /feed, .rss or .xml.',
        )
      if (feeds.some((f) => f.url === url.trim()))
        throw err('feed-duplicate', 'You already follow this feed.', null)
      if (url.includes('not-a-feed'))
        throw err(
          'feed-unreadable',
          "This isn't a feed: it's not RSS or Atom.",
          'Check the address: it should open as a feed (RSS or Atom), not a web page.',
        )
      feeds.push({
        id: feeds.length + 1,
        url: url.trim(),
        title: 'Nightly builds',
        include,
        exclude,
        every,
        lastCheck: Math.floor(Date.now() / 1000),
        problem: null,
        added: latest ? 1 : 0,
        recent: latest
          ? [
              {
                title: 'Build 1042',
                url: 'https://builds.example/1042.tar.xz',
                state: 'added',
                note: null,
              },
            ]
          : [],
        startTorrents,
      })
      return structuredClone(feeds)
    },
    feedsUpdate: async (
      id: number,
      include: string,
      exclude: string,
      every: number,
      startTorrents: boolean,
    ) => {
      const f = feeds.find((x) => x.id === id)
      if (f) Object.assign(f, { include, exclude, every, startTorrents })
      return structuredClone(feeds)
    },
    feedsRemove: async (id: number) => {
      feeds = feeds.filter((x) => x.id !== id)
      return structuredClone(feeds)
    },
    feedsCheck: async (id: number) => {
      const f = feeds.find((x) => x.id === id)
      if (f) {
        f.lastCheck = Math.floor(Date.now() / 1000)
        // A new torrent in the feed, once: it starts when the feed allows it.
        const link = `magnet:?xt=urn:btih:5d1a04c3b2e8f7a6c9d0e1f2a3b4c5d6e7f8a9b${f.id}&dn=ep44`
        if (!f.recent.some((r) => r.url === link)) {
          f.recent.unshift({
            title: 'Episode 44 (torrent)',
            url: link,
            state: f.startTorrents ? 'torrent-started' : 'torrent',
            note: null,
          })
          f.recent = f.recent.slice(0, 8)
          if (f.startTorrents) f.added += 1
        }
      }
      return structuredClone(feeds)
    },
    remoteState: async () => remoteView(),
    remoteSet: async (on: boolean, lan: boolean, port: number) => {
      if (!Number.isInteger(port) || port < 1024 || port > 65535)
        throw err(
          'bad-value',
          'Pick a port from 1024 to 65535.',
          '6800 is what aria2 tools expect.',
        )
      remote = { ...remote, on, lan, port }
      return remoteView()
    },
    remoteNewSecret: async () => {
      remote = { ...remote, secret: remote.secret.split('').reverse().join('') }
      return remoteView()
    },
    netCheckState: async () => structuredClone(netCheck),
    netCheckStart: async () => {
      if (netCheck.running) return structuredClone(netCheck)
      // A run that walks the three networks like the real one: ping, download,
      // upload, then all together, with the live speed ten times a second.
      // Steps are shortened (?fast=1 shortens them more, for tests).
      const sample = [
        {
          name: 'en0',
          label: 'Wi-Fi',
          kind: 'wifi',
          down: 92,
          up: 38,
          idle: 18,
          jitter: 3,
          loaded: 142,
          loadedUp: 96,
          dns: 21,
          isp: 'Airtel Broadband',
          server: 'Mumbai',
        },
        {
          name: 'en7',
          label: 'iPhone USB',
          kind: 'tether',
          down: 41,
          up: 12,
          idle: 46,
          jitter: 11,
          loaded: 88,
          loadedUp: 120,
          dns: 38,
          isp: 'Reliance Jio',
          server: 'Mumbai',
        },
        {
          name: 'en5',
          label: 'Ethernet',
          kind: 'ethernet',
          down: 138,
          up: 96,
          idle: 9,
          jitter: 1,
          loaded: 14,
          loadedUp: 18,
          dns: 12,
          isp: 'Airtel Broadband',
          server: 'Mumbai',
        },
      ]
      const scale = params.get('fast') === '1' ? 0.15 : 1
      const ping = 600 * scale
      const downMs = 3200 * scale
      const upMs = 2600 * scale
      const total = sample.length * (ping + downMs + upMs) + downMs
      let done = 0
      let stopped = false
      demoStop = () => {
        stopped = true
      }
      netCheck.running = true
      netCheck.phase = 'Starting…'
      netCheck.current = { at: Math.floor(Date.now() / 1000), results: [], togetherBps: null }
      const send = () => listener?.({ type: 'netCheck', view: structuredClone(netCheck) })
      const live = (l: SpeedLive | null) => listener?.({ type: 'speedLive', live: l })
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
      const grade = (idle: number, loaded: number) => {
        const add = loaded - idle
        return add < 5
          ? 'A+'
          : add < 30
            ? 'A'
            : add < 60
              ? 'B'
              : add < 200
                ? 'C'
                : add < 400
                  ? 'D'
                  : 'F'
      }
      /** Plays one step: a ramp-up, then a plateau that wobbles. */
      const step = async (
        kind: SpeedLive['step'],
        network: string | null,
        mbps: number,
        ms: number,
      ) => {
        const trace: number[] = []
        const n = Math.max(4, Math.round(ms / 100))
        for (let i = 1; i <= n && !stopped; i++) {
          const x = i / n
          const ramp = 1 - Math.exp(-x * 9)
          const wobble = 1 + Math.sin(i * 1.7) * 0.05 + Math.sin(i * 0.43) * 0.04
          const bps = (mbps * ramp * wobble * 1e6) / 8
          trace.push(bps)
          live({
            step: kind,
            network,
            bps,
            progress: x,
            overall: Math.min(1, (done + x * ms) / total),
            trace: [...trace],
          })
          await wait(ms / n)
        }
        done += ms
      }
      void (async () => {
        for (const n of sample) {
          if (stopped) break
          netCheck.phase = `Testing ${n.label}…`
          send()
          live({
            step: 'ping',
            network: n.label,
            bps: 0,
            progress: 0,
            overall: done / total,
            trace: [],
          })
          await wait(ping)
          done += ping
          await step('down', n.label, n.down, downMs)
          await step('up', n.label, n.up, upMs)
          if (stopped) break
          const worse = Math.max(n.loaded, n.loadedUp)
          netCheck.current!.results.push({
            name: n.name,
            label: n.label,
            kind: n.kind,
            downBps: (n.down * 1e6) / 8,
            upBps: (n.up * 1e6) / 8,
            idleMs: n.idle,
            jitterMs: n.jitter,
            loss: 0,
            loadedMs: n.loaded,
            loadedUpMs: n.loadedUp,
            grade: grade(n.idle, worse),
            dnsMs: n.dns,
            isp: n.isp,
            server: n.server,
            bytes: Math.round(((n.down * 8 + n.up * 7) * 1e6) / 8),
            problem: null,
          })
          send()
        }
        if (!stopped) {
          netCheck.phase = 'Testing every network together…'
          send()
          await step('together', null, 262, downMs)
          netCheck.current!.togetherBps = (262 * 1e6) / 8
        }
        if (netCheck.current!.results.length)
          netCheck.history.unshift(structuredClone(netCheck.current!))
        netCheck.running = false
        netCheck.phase = null
        live(null)
        send()
      })()
      return structuredClone(netCheck)
    },
    netCheckCancel: async () => {
      demoStop()
    },
    netCheckReport: async () => '/Users/demo/Downloads/Fuselane network report.html',
    // appmenu=1: an AppImage that isn't in the apps menu; appmenu=fail can't be added.
    appMenuOffered: async () => params.has('appmenu'),
    appMenuAdd: async () => {
      await new Promise((r) => setTimeout(r, 300))
      if (params.get('appmenu') === 'fail')
        throw err(
          'app-menu',
          "Fuselane can't find the AppImage it was started from.",
          'If you moved or renamed the file, open it again, then try again.',
        )
    },
    appMenuDismiss: async () => {},
    // crash=1 shows the banner offered after a crash.
    unseenCrash: async () =>
      params.get('crash') === '1'
        ? `Fuselane 0.1.0-beta.9 on macos aarch64\nWhere: src/service.rs:2417\nWhat: index out of bounds\n`
        : null,
    reportProblem: async () => {},
    diagnostics: async () =>
      [
        'Fuselane 0.0.0 on demo browser',
        '',
        'Checks:',
        '  ok pinning: interface pinning works',
        '',
        'Networks:',
        ...NETWORKS.map(
          (n) => `  ${n.name} (${n.kind})${n.usable ? ', used' : ''}: 1 IPv4, 0 IPv6`,
        ),
        '',
        `Speed limits: overall ${limits.global} B/s, ${limits.networks.length} per-network`,
        '',
        'Recent downloads (newest first):',
        ...jobs
          .slice(0, 20)
          .map((j) => `  #${j.id} https ${j.status}${j.errorAction ? ` (${j.errorAction})` : ''}`),
      ].join('\n'),
    setLimits: async (next) => {
      // The same rules as the service.
      const max = 100 * 1024 ** 3
      const bad = (m: string) =>
        err('bad-limit', m, 'Use a speed in KB/s or MB/s, or leave it empty for no limit.')
      if (!Number.isFinite(next.global) || next.global < 0 || next.global > max)
        throw bad('That overall limit is too high to be a real speed.')
      const names = new Set<string>()
      for (const n of next.networks) {
        if (!n.name || n.name !== n.name.trim())
          throw bad('A network limit has no valid network name.')
        if (!Number.isFinite(n.rate) || n.rate < 0 || n.rate > max)
          throw bad('That network limit is too high to be a real speed.')
        if (names.has(n.name)) throw bad('A network is listed twice.')
        names.add(n.name)
      }
      limits = {
        global: Math.round(next.global),
        networks: next.networks.filter((n) => n.rate > 0),
        slow: next.slow,
        slowRate: next.slowRate || 1024 * 1024,
      }
      return structuredClone(limits)
    },
    fixLink: async (id, raw) => {
      let url: URL
      try {
        url = new URL(raw.trim())
      } catch {
        throw err(
          'bad-link',
          `"${raw.trim().slice(0, 80)}" isn't a valid link.`,
          'Links start with http:// or https://.',
        )
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw err(
          'bad-link',
          `${url.protocol.replace(':', '')}: links aren't supported. Use an http:// or https:// link.`,
          'Links start with http:// or https://.',
        )
      }
      const j = find(id)
      if (!j.resumable)
        throw err(
          'not-resumable',
          "This download can't continue from a new link.",
          'Start it again instead.',
        )
      j.url = url.href
      j.status = 'running'
      j.error = null
      j.errorAction = null
      j.resumable = false
      emitJobs()
    },
    startOver: async (id) => {
      const j = find(id)
      jobs.splice(jobs.indexOf(j), 1)
      const fresh = make(j.name, j.total ?? 100 * MB, 'running')
      fresh.url = j.url
      emitJobs()
      return fresh.id
    },
    downloadAgain: async (id) => {
      const j = find(id)
      if (j.status !== 'completed' || params.get('missing') !== '1')
        throw err(
          'file-present',
          "The file is still there, so there's nothing to download again.",
          null,
        )
      jobs.splice(jobs.indexOf(j), 1)
      const fresh = make(j.name, j.total ?? 100 * MB, 'running')
      fresh.url = j.url
      emitJobs()
      return fresh.id
    },
    trashFile: async (id) => {
      const j = find(id)
      if (j.status !== 'completed')
        throw err('not-finished', "This download hasn't finished yet, so there's no file.", null)
      jobs.splice(jobs.indexOf(j), 1)
      emitJobs()
    },
    remove: async (id) => {
      find(id)
      jobs.splice(
        jobs.findIndex((x) => x.id === id),
        1,
      )
      emitJobs()
    },
    ...torrents.methods,
    ...sends.methods,
    ...nearby.methods,
    subscribe: async (onEvent) => {
      listener = onEvent
      // Tests stand in for the OS handing over a magnet or .torrent (demo only).
      ;(window as unknown as { __demoOpen?: (t: string) => void }).__demoOpen = (target) =>
        onEvent({ type: 'open', target })
      // And for backend events the demo engine never produces by itself.
      ;(window as unknown as { __demoEvent?: (e: UiEvent) => void }).__demoEvent = onEvent
      // And for anything else that asks the window to show a page (demo only).
      ;(window as unknown as { __demoView?: (v: View) => Promise<void> }).__demoView = async (v) =>
        (await import('./store')).useApp.getState().setView(v)
      emitJobs()
      torrents.send()
      sends.send()
      if (freeze !== null) {
        for (let t = 0; t < freeze; t += 0.2) {
          step(0.2)
          torrents.step(0.2)
        }
        torrents.send()
        for (const j of jobs) if (j.status === 'running') onEvent({ type: 'live', ...live(j) })
        return
      }
      setInterval(tick, 200)
      // Like the service's 5-second tick: start what is due (B8.5).
      setInterval(() => {
        const due = jobs.filter(
          (j) => j.status === 'paused' && j.startAt !== null && j.startAt * 1000 <= Date.now(),
        )
        for (const j of due) void backend.resume(j.id)
      }, 1000)
    },
  }
  return backend
}
