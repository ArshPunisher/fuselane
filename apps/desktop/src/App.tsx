import { useEffect, useState } from 'react'
import {
  DownloadSimple,
  Gauge,
  Gear,
  PaperPlaneTilt,
  Plus,
  PuzzlePiece,
  ShareNetwork,
  SidebarSimple,
} from '@phosphor-icons/react'
import { useApp, type View } from './lib/store'
import { TransferList } from './components/TransferList'
import { TransferDetail } from './components/TransferDetail'
import { TorrentDetail } from './components/TorrentDetail'
import { NewDownload } from './components/NewDownload'
import { NetworkList, NetworksTotal, NetworksView } from './components/NetworksView'
import { NearbyRequestDialog } from './components/NearbyPanel'
import { SettingsView } from './components/SettingsView'
import { BrowsersView, ExtensionNudge } from './components/BrowsersView'
import { SendView } from './components/SendView'
import { SpeedtestView } from './components/SpeedtestView'
import { isSendLink } from './lib/sendLink'
import { Toast } from './components/Toast'
import { UpdateBanner, UpdatedBanner } from './components/UpdateBanner'
import { CrashBanner } from './components/CrashBanner'
import { AppMenuBanner } from './components/AppMenuBanner'
import { WhenDoneBanner } from './components/WhenDoneBanner'
import { SlowToggle } from './components/SlowMode'
import { Welcome } from './components/Welcome'
import { Wordmark } from './components/Wordmark'
import { mark, t, useLocale } from './lib/i18n'

type Layout = 'compact' | 'regular' | 'wide'

function useLayout(): Layout {
  const get = (): Layout =>
    innerWidth >= 1024 ? 'wide' : innerWidth >= 640 ? 'regular' : 'compact'
  const [layout, setLayout] = useState(get)
  useEffect(() => {
    const on = () => setLayout(get())
    addEventListener('resize', on)
    return () => removeEventListener('resize', on)
  }, [])
  return layout
}

const NAV: { id: View; label: string; Icon: typeof DownloadSimple }[] = [
  { id: 'transfers', label: mark('Downloads'), Icon: DownloadSimple },
  { id: 'send', label: mark('Send'), Icon: PaperPlaneTilt },
  { id: 'speedtest', label: mark('Speedtest'), Icon: Gauge },
  { id: 'networks', label: mark('Networks'), Icon: ShareNetwork },
  { id: 'browsers', label: mark('Extension'), Icon: PuzzlePiece },
  { id: 'settings', label: mark('Settings'), Icon: Gear },
]

function Nav({ kind }: { kind: 'sidebar' | 'rail' | 'tabs' }) {
  const view = useApp((s) => s.view)
  const setView = useApp((s) => s.setView)
  const active = useApp((s) => s.jobs.filter((j) => j.status === 'running').length)
  // The Microsoft Store copy has no browser extension (store.rs): no Extension page either.
  const store = useApp((s) => s.info?.store ?? false)
  return (
    <nav className={`nav nav-${kind}`} aria-label={t('Main')}>
      {NAV.filter(({ id }) => !(store && id === 'browsers')).map(({ id, label: en, Icon }) => {
        const label = t(en)
        return (
          <button
            key={id}
            className="nav-item"
            aria-current={view === id ? 'page' : undefined}
            onClick={() => setView(id)}
            title={kind === 'rail' ? label : undefined}
          >
            <Icon
              size={kind === 'tabs' ? 22 : 18}
              aria-hidden
              weight={view === id ? 'fill' : 'regular'}
            />
            <span className={kind === 'rail' ? 'sr-only' : 'nav-label'}>{label}</span>
            {id === 'transfers' && active > 0 && kind !== 'tabs' && (
              <span className="nav-count num">{active}</span>
            )}
          </button>
        )
      })}
    </nav>
  )
}

function NewButton({ iconOnly = false }: { iconOnly?: boolean }) {
  const setAdding = useApp((s) => s.setAdding)
  return (
    <button
      className={iconOnly ? 'icon-btn icon-btn-primary' : 'btn btn-primary'}
      onClick={() => setAdding(true)}
      aria-label={iconOnly ? t('New download') : undefined}
    >
      <Plus size={16} aria-hidden weight="bold" />
      {!iconOnly && t('New download')}
    </button>
  )
}

/** Closes or opens the sidebar (wide windows). */
function NavToggle({ open }: { open: boolean }) {
  const toggle = useApp((s) => s.toggleNav)
  const label = open ? t('Close the sidebar') : t('Open the sidebar')
  return (
    <button
      className="icon-btn"
      aria-expanded={open}
      aria-label={label}
      title={label}
      onClick={toggle}
    >
      <SidebarSimple size={18} aria-hidden />
    </button>
  )
}

function Brand({ onClick }: { onClick?: () => void }) {
  const demo = useApp((s) => s.backend?.demo)
  return (
    <div className="brand">
      {onClick ? (
        <button className="brand-btn" title={t('Close the sidebar')} onClick={onClick}>
          <Wordmark />
        </button>
      ) : (
        <Wordmark />
      )}
      {demo && (
        <span className="chip" title={t('Running in a browser: these transfers are simulated.')}>
          {t('Demo data')}
        </span>
      )}
    </div>
  )
}

function Transfers({ layout }: { layout: Layout }) {
  const jobs = useApp((s) => s.jobs)
  const torrents = useApp((s) => s.torrents)
  const selected = useApp((s) => s.selected)
  const selectedTorrent = useApp((s) => s.selectedTorrent)
  const select = useApp((s) => s.select)
  const selectTorrent = useApp((s) => s.selectTorrent)
  const job = jobs.find((j) => j.id === selected)
  const torrent = torrents.find((t) => t.id === selectedTorrent)

  // On wide windows keep something in the detail pane.
  useEffect(() => {
    if (layout !== 'wide' || selected !== null || selectedTorrent !== null) return
    const first = jobs.find((j) => j.status === 'running') ?? jobs[0]
    if (first) select(first.id)
    else if (torrents[0]) selectTorrent(torrents[0].id)
  }, [layout, selected, selectedTorrent, jobs, torrents, select, selectTorrent])

  if (layout === 'wide') {
    return (
      <div className="split">
        <div className="pane-list">
          <TransferList />
        </div>
        <div className="pane-detail">
          {job ? (
            <TransferDetail key={job.id} job={job} onBack={null} />
          ) : torrent ? (
            <TorrentDetail key={torrent.id} t={torrent} onBack={null} />
          ) : (
            <div className="detail-empty muted">{t('Pick a download to see it fuse.')}</div>
          )}
        </div>
      </div>
    )
  }
  if (job) return <TransferDetail key={job.id} job={job} onBack={() => select(null)} />
  if (torrent)
    return <TorrentDetail key={torrent.id} t={torrent} onBack={() => selectTorrent(null)} />
  return <TransferList />
}

export function App() {
  const start = useApp((s) => s.start)
  const view = useApp((s) => s.view)
  const store = useApp((s) => s.info?.store ?? false)
  const setAdding = useApp((s) => s.setAdding)
  const layout = useLayout()
  const navOpen = useApp((s) => (s.view === 'send' ? s.sendNavOpen : s.navOpen))
  const toggleNav = useApp((s) => s.toggleNav)
  // Every component below re-renders when the language changes, so t() reads the new one.
  useLocale()

  useEffect(() => {
    void start()
  }, [start])

  // Shortcuts: Cmd/Ctrl+N opens the dialog; pasting a link anywhere starts one.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      const k = e.key.toLowerCase()
      if (mod && k === 'n') {
        e.preventDefault()
        setAdding(true)
        return
      }
      if (mod && (k === ',' || k === '1' || k === '2' || k === '3' || k === '4' || k === '5')) {
        e.preventDefault()
        useApp
          .getState()
          .setView(
            k === '2'
              ? 'networks'
              : k === '1'
                ? 'transfers'
                : k === '4'
                  ? 'send'
                  : k === '5'
                    ? 'speedtest'
                    : 'settings',
          )
        return
      }
      // The rest only apply outside text fields and dialogs.
      const t = e.target as HTMLElement | null
      if (mod || e.altKey) return
      if (
        t &&
        (t.tagName === 'INPUT' ||
          t.tagName === 'TEXTAREA' ||
          t.tagName === 'SELECT' ||
          t.isContentEditable)
      )
        return
      if (document.querySelector('dialog[open]')) return
      const s = useApp.getState()
      if (s.view !== 'transfers') return
      // Below 1024 px a download's page replaces the list: there the arrows and Space
      // belong to reading and scrolling it, not to moving between downloads.
      if (s.selected !== null && innerWidth < 1024 && e.key !== 'Escape') return
      const ids = s.jobs.map((j) => j.id)
      const at = s.selected === null ? -1 : ids.indexOf(s.selected)
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const next = e.key === 'ArrowDown' ? Math.min(ids.length - 1, at + 1) : Math.max(0, at - 1)
        if (ids[next] !== undefined) s.select(ids[next])
      } else if (e.key === 'Escape' && s.selected !== null && innerWidth < 1024) {
        s.select(null)
      } else if (
        e.key === ' ' &&
        s.selected !== null &&
        (!t || t === document.body || t.id === 'main')
      ) {
        const job = s.jobs.find((j) => j.id === s.selected)
        if (!job) return
        e.preventDefault()
        if (job.status === 'running' || job.status === 'queued') void s.act((b) => b.pause(job.id))
        else if (job.resumable) void s.act((b) => b.resume(job.id))
      }
    }
    const paste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      const text = e.clipboardData?.getData('text') ?? ''
      if (isSendLink(text)) useApp.getState().openReceive(text.trim())
      else if (/^(https?:\/\/|magnet:\?)/i.test(text.trim())) setAdding(true, text.trim())
    }
    // Dropping a link (from a browser's address bar or a page) starts one too.
    const over = (e: DragEvent) => {
      if (
        e.dataTransfer?.types.some(
          (t) => t === 'text/uri-list' || t === 'text/plain' || t === 'Files',
        )
      )
        e.preventDefault()
    }
    const drop = (e: DragEvent) => {
      const file = [...(e.dataTransfer?.files ?? [])].find((f) => /\.torrent$/i.test(f.name))
      if (file) {
        e.preventDefault()
        void useApp.getState().dropTorrent(file)
        return
      }
      // Never let the webview navigate to a dropped file.
      if (e.dataTransfer?.files.length) e.preventDefault()
      const text = (
        e.dataTransfer?.getData('text/uri-list') ||
        e.dataTransfer?.getData('text/plain') ||
        ''
      )
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('#'))
      if (text && isSendLink(text)) {
        e.preventDefault()
        useApp.getState().openReceive(text)
      } else if (text && /^(https?:\/\/|magnet:\?)/i.test(text)) {
        e.preventDefault()
        setAdding(true, text)
      }
    }
    addEventListener('keydown', key)
    addEventListener('paste', paste)
    addEventListener('dragover', over)
    addEventListener('drop', drop)
    return () => {
      removeEventListener('keydown', key)
      removeEventListener('paste', paste)
      removeEventListener('dragover', over)
      removeEventListener('drop', drop)
    }
  }, [setAdding])

  const backend = useApp((s) => s.backend)

  // The desktop app gets dropped files from the OS with their paths. A .torrent
  // dropped anywhere but on a Nearby device starts a download.
  useEffect(() => {
    if (!backend) return
    return backend.onFileDrop((e) => {
      if (e.type !== 'drop') return
      if (document.elementFromPoint(e.x, e.y)?.closest('[data-device]')) return
      const torrent = e.paths.find((p) => /\.torrent$/i.test(p))
      if (torrent) setAdding(true, torrent)
    })
  }, [backend, setAdding])

  // Pages appear once the backend is connected, so no button can be clicked into
  // the moment where its action would silently do nothing.
  const connected = backend !== null
  const page = !connected ? (
    <div className="page" aria-busy="true" aria-label={t('Starting Fuselane')} />
  ) : view === 'networks' ? (
    <NetworksView />
  ) : view === 'browsers' && !store ? (
    <BrowsersView />
  ) : view === 'settings' ? (
    <SettingsView />
  ) : view === 'send' ? (
    <SendView />
  ) : view === 'speedtest' ? (
    <SpeedtestView />
  ) : (
    <Transfers layout={layout} />
  )

  return (
    <div
      className="app"
      data-layout={layout}
      data-nav={layout === 'wide' && !navOpen ? 'closed' : undefined}
    >
      <a className="skip" href="#main">
        {t('Skip to content')}
      </a>
      {layout === 'wide' && !navOpen && (
        <aside className="rail">
          <button
            className="rail-mark"
            aria-label={t('Open the sidebar')}
            title={t('Open the sidebar')}
            onClick={toggleNav}
          >
            <Wordmark short />
          </button>
          <NewButton iconOnly />
          <Nav kind="rail" />
          <div className="rail-end">
            <NavToggle open={false} />
          </div>
        </aside>
      )}
      {layout === 'wide' && navOpen && (
        <aside className="sidebar">
          <div className="sidebar-top">
            <Brand onClick={toggleNav} />
            <NavToggle open />
          </div>
          <NewButton />
          <Nav kind="sidebar" />
          <div className="sidebar-nets">
            <SlowToggle />
            <NetworksTotal />
            <NetworkList compact />
          </div>
        </aside>
      )}
      {layout === 'regular' && (
        <aside className="rail">
          <NewButton iconOnly />
          <Nav kind="rail" />
        </aside>
      )}
      <div className="main-col">
        {layout !== 'wide' && (
          <header className="topbar">
            <Brand />
            {layout === 'compact' && <NewButton iconOnly />}
          </header>
        )}
        <main className="main" id="main" tabIndex={-1}>
          <UpdatedBanner />
          <WhenDoneBanner />
          <UpdateBanner />
          <CrashBanner />
          <AppMenuBanner />
          {connected && view === 'transfers' && <ExtensionNudge />}
          {page}
        </main>
        {layout === 'compact' && <Nav kind="tabs" />}
      </div>
      <NewDownload />
      <NearbyRequestDialog />
      {connected && <Welcome />}
      <Toast />
    </div>
  )
}
