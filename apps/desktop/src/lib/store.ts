import { create } from 'zustand'
import { connect, toUiError, type Backend } from './backend'
import { setNetPrefs } from './lanes'
import { setSpeedUnit, type SpeedUnit } from './format'
import { isSendLink } from './sendLink'
import { t } from './i18n'
import type {
  NearbyView,
  NetCheckView,
  SpeedLive,
  AppInfo,
  Automation,
  AutomationView,
  JobView,
  LimitsView,
  Live,
  NetPref,
  ReceiveView,
  ShareView,
  TorrentView,
  NetView,
  UiError,
  UpdateInfo,
  ToolSetup,
  UpdateProgress,
  WhenDone,
} from './types'

/** Rate history for the Stream graph: newest last, about five samples a second. */
export interface History {
  names: string[]
  rates: number[][]
}
const HISTORY = 300

export type View = 'transfers' | 'send' | 'speedtest' | 'networks' | 'browsers' | 'settings'

/**
 * The page that can really be shown. The Microsoft Store copy has no Extension page (its
 * sidebar item is hidden): anything that still asks for it lands on Downloads. Every
 * other build shows what was asked for, and so does an app that hasn't said yet.
 */
export function shownView(asked: View, info: AppInfo | null): View {
  return asked === 'browsers' && info?.store ? 'transfers' : asked
}
export type Theme = 'system' | 'light' | 'dark'

interface State {
  backend: Backend | null
  ready: boolean
  info: AppInfo | null
  jobs: JobView[]
  torrents: TorrentView[]
  /** Fuse Send: files shared from here, and files arriving from links. */
  shares: ShareView[]
  /** Nearby: devices, visibility, requests and transfers (null until started). */
  nearby: NearbyView | null
  netCheck: NetCheckView | null
  /** The speed test as it runs; null when nothing runs. */
  speedLive: SpeedLive | null
  receives: ReceiveView[]
  /** A Fuse Send link handed to the Send page by paste or drop. */
  receiveDraft: string
  /** Words typed and not sent yet, by device: they stay with whom they're for. */
  nearbyDrafts: Record<string, string>
  setNearbyDraft: (id: string, change: (now: string) => string) => void
  /** The Send page's tab: Nearby devices, or Fuse Send links. */
  sendTab: 'nearby' | 'link'
  setSendTab(tab: 'nearby' | 'link'): void
  /** The sidebar is open (wide windows). Send has its own, closed on every visit. */
  navOpen: boolean
  sendNavOpen: boolean
  toggleNav(): void
  /** The Nearby device picked (null: the first one), and which side of it shows. */
  nearbyOpen: string | null
  /** The panel with a device's files and chat is there. */
  nearbyPanel: boolean
  setNearbyPanel(on: boolean): void
  nearbySide: 'files' | 'chat'
  setNearbyOpen(id: string | null, side?: 'files' | 'chat'): void
  /** Per device and side (`seenKey`), the newest row seen; later ones count as new. */
  nearbySeen: Record<string, number>
  nearbyRead(id: string, seq: number): void
  /** Opens the Send page with a link ready to receive. */
  openReceive(link: string): void
  /** The torrent shown in the detail pane (torrents and downloads share it). */
  selectedTorrent: string | null
  live: Record<number, Live>
  history: Record<number, History>
  networks: NetView[]
  limits: LimitsView
  netPrefs: NetPref[]
  update: UpdateInfo | null
  updateDismissed: boolean
  /** Set while the update downloads or installs. */
  updateProgress: UpdateProgress | null
  /** Video helpers being fetched (yt-dlp, ffmpeg, deno), or null. */
  toolSetup: ToolSetup | null
  /** Why the last update attempt failed, with what to do. */
  updateError: UiError | null
  selected: number | null
  view: View
  /** The welcome (guided first run) is open. */
  welcomeOpen: boolean
  /** A feed address the extension handed over: Feeds opens with it (B10.8). */
  feedDraft: string | null
  adding: boolean
  /** A link handed to the dialog by paste or drop. */
  draft: string
  /** A dropped .torrent's contents, handed to the dialog. */
  draftTorrent: Uint8Array | null
  /** Bumped on every hand-off, so one arriving while the dialog is open still applies. */
  draftSeq: number
  toast: (UiError & { at: number }) | null
  theme: Theme
  speedUnit: SpeedUnit
  setSpeedUnit(u: SpeedUnit): void
  /** Schedule, when-done action, keep awake, sorting; loaded at start. */
  automation: AutomationView | null
  /** A sleep / shut-down / quit counting down, until when (ms since epoch). */
  whenDone: { action: WhenDone; endsAt: number } | null
  setAutomation(a: Automation): Promise<boolean>
  cancelWhenDone(): Promise<void>
  start(): Promise<void>
  select(id: number | null): void
  selectTorrent(id: string | null): void
  setView(v: View): void
  setAdding(open: boolean, draft?: string): void
  /** Opens the dialog with a dropped .torrent file (checked for size first). */
  dropTorrent(file: File): Promise<void>
  setTheme(t: Theme): void
  dismissToast(): void
  refreshNetworks(): Promise<void>
  /** Saves limits; true when the backend accepted them. */
  saveLimits(next: LimitsView): Promise<boolean>
  setSlow(on: boolean): Promise<void>
  /** Saves a network's name and colour; true when accepted. */
  saveNetPref(pref: NetPref): Promise<boolean>
  /** Checks the feed; quiet=true never shows errors (the launch check). */
  checkUpdate(quiet: boolean): Promise<'available' | 'current' | 'error'>
  dismissUpdate(): void
  installUpdate(): Promise<void>
  cancelUpdate(): Promise<void>
  /** Runs an action; failures become a toast. Returns false on failure. */
  act(f: (b: Backend) => Promise<unknown>): Promise<boolean>
}

function savedUnit(): SpeedUnit {
  try {
    const u = localStorage.getItem('fuselane.speedUnit')
    const unit: SpeedUnit = u === 'bits' ? 'bits' : 'bytes'
    setSpeedUnit(unit)
    return unit
  } catch {
    return 'bytes'
  }
}

function savedTheme(): Theme {
  try {
    const t = localStorage.getItem('fuselane.theme')
    return t === 'light' || t === 'dark' ? t : 'system'
  } catch {
    return 'system'
  }
}

export function applyTheme(t: Theme) {
  if (t === 'system') delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = t
}

const sameValue = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) ||
  (typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b))

/**
 * The new list, reusing the previous object for every row whose data is the same.
 * An IPC event delivers fresh objects for all rows, which would re-render every row
 * of a long list for one change; with the objects kept, memoised rows skip it. The
 * previous array itself is returned when nothing changed at all.
 */
export function shareUnchanged<T extends { id: number }>(prev: T[], next: T[]): T[] {
  const before = new Map(prev.map((p) => [p.id, p]))
  const out = next.map((n) => {
    const p = before.get(n.id)
    if (!p) return n
    const keys = new Set([...Object.keys(p), ...Object.keys(n)])
    for (const k of keys) {
      if (!sameValue((p as Record<string, unknown>)[k], (n as Record<string, unknown>)[k])) return n
    }
    return p
  })
  return out.length === prev.length && out.every((o, i) => o === prev[i]) ? prev : out
}

/**
 * The live snapshots and rate history of downloads that are no longer in the list.
 * They are never needed again, and left alone they grow for as long as the window
 * lives (days, in the tray). Maps with nothing to drop keep their identity, so
 * nothing re-renders for them.
 */
export function forgetGone(
  s: Pick<State, 'live' | 'history'>,
  jobs: readonly { id: number }[],
): Pick<State, 'live' | 'history'> {
  const ids = new Set(jobs.map((j) => j.id))
  const keep = <T>(m: Record<number, T>): Record<number, T> => {
    const out: Record<number, T> = {}
    let dropped = false
    for (const k of Object.keys(m)) {
      const id = Number(k)
      if (ids.has(id)) out[id] = m[id] as T
      else dropped = true
    }
    return dropped ? out : m
  }
  return { live: keep(s.live), history: keep(s.history) }
}

/** Whether the sidebar was left open. */
function savedNav(): boolean {
  try {
    return localStorage.getItem('fuselane.nav') !== 'closed'
  } catch {
    return true
  }
}

export const useApp = create<State>((set, get) => ({
  backend: null,
  ready: false,
  info: null,
  jobs: [],
  torrents: [],
  shares: [],
  nearby: null,
  netCheck: null,
  speedLive: null,
  receives: [],
  receiveDraft: '',
  nearbyDrafts: {},
  setNearbyDraft: (id, change) =>
    set((s) => ({ nearbyDrafts: { ...s.nearbyDrafts, [id]: change(s.nearbyDrafts[id] ?? '') } })),
  sendTab: 'nearby',
  setSendTab: (sendTab) => set({ sendTab }),
  navOpen: savedNav(),
  sendNavOpen: false,
  toggleNav: () => {
    const s = get()
    if (s.view === 'send') return set({ sendNavOpen: !s.sendNavOpen })
    try {
      localStorage.setItem('fuselane.nav', s.navOpen ? 'closed' : 'open')
    } catch {
      /* not kept */
    }
    set({ navOpen: !s.navOpen })
  },
  nearbyOpen: null,
  nearbyPanel: true,
  setNearbyPanel: (nearbyPanel) => set({ nearbyPanel }),
  nearbySide: 'chat',
  setNearbyOpen: (nearbyOpen, side) =>
    set((s) => ({ nearbyOpen, nearbyPanel: true, nearbySide: side ?? s.nearbySide })),
  nearbySeen: {},
  nearbyRead: (id, seq) =>
    set((s) =>
      (s.nearbySeen[id] ?? 0) >= seq ? s : { nearbySeen: { ...s.nearbySeen, [id]: seq } },
    ),
  selectedTorrent: null,
  live: {},
  history: {},
  networks: [],
  limits: { global: 0, networks: [], slow: false, slowRate: 1024 * 1024 },
  netPrefs: [],
  update: null,
  updateDismissed: false,
  updateProgress: null,
  toolSetup: null,
  updateError: null,
  selected: null,
  view: 'transfers',
  feedDraft: null,
  welcomeOpen: false,
  adding: false,
  automation: null,
  whenDone: null,
  draft: '',
  draftTorrent: null,
  draftSeq: 0,
  toast: null,
  theme: savedTheme(),
  speedUnit: savedUnit(),

  start() {
    // React StrictMode runs effects twice in development: without this, two
    // backends (two demo simulations, or two subscriptions) ran side by side and
    // the window flipped between them.
    starting ??= startOnce()
    return starting
  },
  select: (id) => set({ selected: id, selectedTorrent: null }),
  selectTorrent: (id) => set({ selectedTorrent: id, selected: null }),
  setView: (asked) =>
    set((s) => {
      const view = shownView(asked, s.info)
      return {
        view,
        sendNavOpen: view === 'send' && s.view === 'send' ? s.sendNavOpen : false,
      }
    }),
  openReceive: (link) =>
    set({
      view: 'send',
      sendTab: 'link',
      receiveDraft: link,
      adding: false,
      sendNavOpen: false,
    }),
  setAdding: (adding, draft) =>
    set((s) => ({
      adding,
      draft: draft ?? '',
      draftTorrent: adding ? s.draftTorrent : null,
      draftSeq: s.draftSeq + 1,
    })),
  async dropTorrent(file) {
    const MAX = 8 * 1024 * 1024
    if (file.size > MAX) {
      set({
        toast: {
          code: 'torrent-too-big',
          message: t('That file is {size} MiB; a .torrent file is at most 8 MiB.', {
            size: Math.ceil(file.size / 1024 / 1024),
          }),
          hint: t('Drop the .torrent file, not the download itself.'),
          at: Date.now(),
        },
      })
      return
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      set((s) => ({ draftTorrent: bytes, draft: '', adding: true, draftSeq: s.draftSeq + 1 }))
    } catch (e) {
      set({ toast: { ...toUiError(e), at: Date.now() } })
    }
  },
  setTheme(theme) {
    try {
      localStorage.setItem('fuselane.theme', theme)
    } catch {
      /* private mode: the choice lasts for this session */
    }
    applyTheme(theme)
    set({ theme })
  },
  dismissToast: () => set({ toast: null }),
  setSpeedUnit: (speedUnit) => {
    setSpeedUnit(speedUnit)
    try {
      localStorage.setItem('fuselane.speedUnit', speedUnit)
    } catch {
      // Private mode: it lasts until the window closes.
    }
    set({ speedUnit })
  },
  setAutomation: async (a) => {
    const b = get().backend
    if (!b) return false
    try {
      set({ automation: await b.setAutomation(a) })
      return true
    } catch (e) {
      set({ toast: { ...toUiError(e), at: Date.now() } })
      return false
    }
  },
  cancelWhenDone: async () => {
    set({ whenDone: null })
    await get()
      .backend?.cancelWhenDone()
      .catch(() => {})
  },
  async checkUpdate(quiet) {
    const b = get().backend
    if (!b) return 'error'
    try {
      const update = await b.checkUpdate()
      set({ update, updateDismissed: false })
      return update ? 'available' : 'current'
    } catch (e) {
      if (!quiet) set({ toast: { ...toUiError(e), at: Date.now() } })
      return 'error'
    }
  },
  dismissUpdate: () => set({ updateDismissed: true }),
  async installUpdate() {
    const b = get().backend
    if (!b || get().updateProgress) return
    set({
      updateError: null,
      updateProgress: {
        phase: 'downloading',
        done: 0,
        total: get().update?.size ?? null,
        rate: 0,
        networks: 0,
      },
    })
    try {
      // On success the app restarts, so this only returns on failure.
      await b.installUpdate()
    } catch (e) {
      const err = toUiError(e)
      set({ updateProgress: null, updateError: err.code === 'update-cancelled' ? null : err })
    }
  },
  async cancelUpdate() {
    await get()
      .backend?.cancelUpdate()
      .catch(() => {})
  },
  async setSlow(on) {
    const b = get().backend
    if (!b) return
    try {
      set({ limits: await b.setSlow(on) })
    } catch (e) {
      set({ toast: { ...toUiError(e), at: Date.now() } })
    }
  },
  async saveNetPref(pref) {
    const b = get().backend
    if (!b) return false
    try {
      const netPrefs = await b.setNetworkPref(pref)
      setNetPrefs(netPrefs)
      set({ netPrefs })
      return true
    } catch (e) {
      set({ toast: { ...toUiError(e), at: Date.now() } })
      return false
    }
  },
  async saveLimits(next) {
    const b = get().backend
    if (!b) return false
    try {
      set({ limits: await b.setLimits(next) })
      return true
    } catch (e) {
      set({ toast: { ...toUiError(e), at: Date.now() } })
      return false
    }
  },
  async refreshNetworks() {
    const b = get().backend
    if (!b) return
    try {
      set({ networks: await b.listNetworks() })
    } catch (e) {
      set({ toast: { ...toUiError(e), at: Date.now() } })
    }
  },
  async act(f) {
    const b = get().backend
    if (!b) return false
    try {
      await f(b)
      return true
    } catch (e) {
      set({ toast: { ...toUiError(e), at: Date.now() } })
      return false
    }
  },
}))

let starting: Promise<void> | null = null

async function startOnce(): Promise<void> {
  const set = useApp.setState
  const get = useApp.getState
  if (get().backend) return
  applyTheme(get().theme)
  try {
    const backend = await connect()
    set({ backend })
    const [info, networks, limits] = await Promise.all([
      backend.appInfo(),
      backend.listNetworks().catch(() => []),
      backend
        .getLimits()
        .catch(() => ({ global: 0, networks: [], slow: false, slowRate: 1024 * 1024 })),
    ])
    const netPrefs = await backend.networkPrefs().catch(() => [])
    setNetPrefs(netPrefs)
    // A page picked before the app said what it is (info was still null) is checked
    // now: the Store copy has no Extension page, so that choice becomes Downloads.
    set((s) => ({ info, networks, limits, netPrefs, view: shownView(s.view, info) }))
    backend
      .automation()
      .then((automation) => set({ automation }))
      .catch(() => {})
    // The first list fills the page until the first event; it never overwrites a newer event.
    let heard = false
    let heardSends = false
    backend
      .sendsState()
      .then(([shares, receives]) => {
        if (!heardSends) set({ shares, receives })
      })
      .catch(() => {})
    backend
      .listTorrents()
      .then((torrents) => {
        if (!heard) set({ torrents })
      })
      .catch(() => {})
    await backend.subscribe((e) => {
      if (e.type === 'networks') {
        set({ networks: e.networks })
        return
      }
      if (e.type === 'show') {
        // A download from the browser started: it's the one shown now.
        set({ view: 'transfers', selected: e.id, selectedTorrent: null })
        return
      }
      if (e.type === 'open' && isSendLink(e.target)) {
        // The share page's "Open in Fuselane": receive it on the Send page.
        get().openReceive(e.target)
        return
      }
      if (e.type === 'open' && e.target.startsWith('fuselane-feed:')) {
        // The extension's "Follow this site's feed": Feeds opens with the address.
        set({
          view: 'transfers',
          adding: false,
          feedDraft: e.target.slice('fuselane-feed:'.length),
        })
        return
      }
      if (e.type === 'open') {
        // The OS handed over a magnet link or a .torrent file: start the dialog with it.
        set((s) => ({
          view: 'transfers',
          adding: true,
          draft: e.target,
          draftTorrent: null,
          draftSeq: s.draftSeq + 1,
        }))
        return
      }
      if (e.type === 'torrents') {
        heard = true
        const ids = new Set(e.torrents.map((t) => t.id))
        set((s) => ({
          torrents: e.torrents,
          selectedTorrent:
            s.selectedTorrent !== null && !ids.has(s.selectedTorrent) ? null : s.selectedTorrent,
        }))
        return
      }
      if (e.type === 'nearby') {
        set({ nearby: e.view })
        return
      }
      if (e.type === 'netCheck') {
        set({ netCheck: e.view })
        return
      }
      if (e.type === 'toolSetup') {
        set({ toolSetup: e.setup.tools.length > 0 ? e.setup : null })
        return
      }
      if (e.type === 'speedLive') {
        set({ speedLive: e.live })
        return
      }
      if (e.type === 'update') {
        // Late progress after a cancel or failure must not bring the bar back.
        if (get().updateProgress) set({ updateProgress: e.progress })
        return
      }
      if (e.type === 'sends') {
        heardSends = true
        set({ shares: e.shares, receives: e.receives })
        return
      }
      if (e.type === 'whenDone') {
        set({ whenDone: { action: e.action, endsAt: Date.now() + e.seconds * 1000 } })
        return
      }
      if (e.type === 'whenDoneCancelled') {
        set({ whenDone: null })
        return
      }
      if (e.type === 'automation') {
        set({ automation: e.view })
        return
      }
      if (e.type === 'jobs') {
        const ids = new Set(e.jobs.map((j) => j.id))
        set((s) => ({
          jobs: shareUnchanged(s.jobs, e.jobs),
          ready: true,
          selected: s.selected !== null && !ids.has(s.selected) ? null : s.selected,
          ...forgetGone(s, e.jobs),
        }))
        return
      }
      const { type: _t, ...live } = e
      set((s) => {
        const prev = s.history[live.id]
        const names = live.networks.map((n) => n.name)
        const rates =
          prev && prev.names.join() === names.join() ? prev.rates.slice(-HISTORY + 1) : []
        rates.push(live.networks.map((n) => n.rate))
        return {
          live: { ...s.live, [live.id]: live },
          history: { ...s.history, [live.id]: { names, rates } },
        }
      })
    })
  } catch (e) {
    set({ ready: true, toast: { ...toUiError(e), at: Date.now() } })
  }
}
