import { useEffect, useState } from 'react'
import { useApp } from '../lib/store'
import type {
  AfterDownload,
  Automation,
  LowBattery,
  NameTaken,
  WhenDone,
  WindowPrefs,
} from '../lib/types'
import { mark, t, tb } from '../lib/i18n'

/** Each day's short and full name, Monday first. */
const DAYS: [string, string][] = [
  [mark('Mon'), mark('Monday')],
  [mark('Tue'), mark('Tuesday')],
  [mark('Wed'), mark('Wednesday')],
  [mark('Thu'), mark('Thursday')],
  [mark('Fri'), mark('Friday')],
  [mark('Sat'), mark('Saturday')],
  [mark('Sun'), mark('Sunday')],
]

/** 75 → "01:15", for <input type="time">. */
function hhmm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

function minutesOf(value: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(value)
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  return h < 24 && min < 60 ? h * 60 + min : null
}

/** Saves one change to the automation settings. */
function useAutomation(): [Automation | null, (next: Automation) => Promise<boolean>] {
  const view = useApp((s) => s.automation)
  const save = useApp((s) => s.setAutomation)
  return [view?.settings ?? null, save]
}

export function DownloadsAtOnceSetting() {
  const backend = useApp((s) => s.backend)
  const [n, setN] = useState<number | null>(null)
  const [status, setStatus] = useState('')
  useEffect(() => {
    void backend
      ?.maxRunning()
      .then(setN)
      .catch(() => setN(3))
  }, [backend])
  async function change(next: number) {
    if (!backend || next < 1 || next > 8) return
    setStatus('')
    try {
      setN(await backend.setMaxRunning(next))
      setStatus(next === 1 ? t('One at a time.') : t('Up to {n} at once.', { n: next }))
    } catch {
      setStatus(t("Couldn't save that. Try again."))
    }
  }
  return (
    <div className="setting">
      <div>
        <p className="setting-name" id="at-once-label">
          {t('Downloads at once')}
        </p>
        <p className="muted">
          {t('Each one already uses every network. More start as others finish.')}
        </p>
        <p className="muted" role="status">
          {status}
        </p>
      </div>
      <div className="stepper" role="group" aria-labelledby="at-once-label">
        <button
          type="button"
          className="btn"
          aria-label={t('One fewer')}
          disabled={n === null || n <= 1}
          onClick={() => n !== null && void change(n - 1)}
        >
          −
        </button>
        <output className="num stepper-value" aria-live="polite">
          {n ?? ''}
        </output>
        <button
          type="button"
          className="btn"
          aria-label={t('One more')}
          disabled={n === null || n >= 8}
          onClick={() => n !== null && void change(n + 1)}
        >
          +
        </button>
      </div>
    </div>
  )
}

export function ScheduleSetting() {
  const [settings, save] = useAutomation()
  const view = useApp((s) => s.automation)
  const [start, setStart] = useState('01:00')
  const [stop, setStop] = useState('07:00')
  const [days, setDays] = useState<boolean[]>(Array(7).fill(true))
  const [error, setError] = useState('')
  // Re-read only when the saved schedule itself changes, so changing another
  // setting never wipes times or days still being edited.
  const savedKey = settings
    ? `${settings.schedule.start}-${settings.schedule.stop}-${settings.schedule.days.join()}`
    : ''
  useEffect(() => {
    if (!settings) return
    setStart(hhmm(settings.schedule.start))
    setStop(hhmm(settings.schedule.stop))
    setDays(settings.schedule.days)
  }, [savedKey])
  if (!settings) return null
  const s = settings.schedule
  const a = minutesOf(start)
  const b = minutesOf(stop)
  const changed = a !== s.start || b !== s.stop || days.some((d, i) => d !== s.days[i])
  const enabled = s.enabled

  async function apply(next: Partial<Automation['schedule']>) {
    if (!settings) return
    setError('')
    const ok = await save({ ...settings, schedule: { ...settings.schedule, ...next } })
    if (!ok) setError(t('Not saved. Check the times and days.'))
  }

  return (
    <form
      className="setting setting-stack"
      aria-label={t('Download schedule')}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (a === null || b === null) {
          setError(t('Enter times like 01:00.'))
          return
        }
        void apply({ start: a, stop: b, days })
      }}
    >
      <div className="setting-row">
        <div>
          <p className="setting-name">{t('Schedule')}</p>
          <p className="muted">
            {t(
              'Only download between two times, for example at night when data is cheap. Downloads outside it wait, and running ones pause and carry on next time.',
            )}
          </p>
          <p className="muted" role="status">
            {enabled && view?.next ? tb(view.next) : ''}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          className="switch"
          aria-label={t('Download only on a schedule')}
          aria-checked={enabled}
          onClick={() => void apply({ enabled: !enabled })}
        />
      </div>
      {enabled && (
        <div className="schedule-fields">
          <div className="field">
            <label htmlFor="sched-start">{t('From')}</label>
            <input
              id="sched-start"
              name="start"
              type="time"
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="sched-stop">{t('Until')}</label>
            <input
              id="sched-stop"
              name="stop"
              type="time"
              value={stop}
              onChange={(e) => setStop(e.target.value)}
            />
          </div>
          <fieldset className="days">
            <legend>{t('Days')}</legend>
            {DAYS.map(([d, full], i) => (
              <button
                key={d}
                type="button"
                className="day"
                aria-pressed={days[i]}
                aria-label={t(full)}
                onClick={() => setDays(days.map((x, j) => (j === i ? !x : x)))}
              >
                {t(d)}
              </button>
            ))}
          </fieldset>
          <button type="submit" className="btn" disabled={!changed}>
            {t('Save')}
          </button>
          {a !== null && b !== null && b < a && (
            <p className="field-help schedule-note">
              {t('Runs overnight: from {start} until {stop} the next morning.', { start, stop })}
            </p>
          )}
          {error && (
            <p className="field-error schedule-note" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </form>
  )
}

const WHEN_DONE: { id: WhenDone; label: string }[] = [
  { id: 'nothing', label: mark('Nothing') },
  { id: 'sleep', label: mark('Sleep') },
  { id: 'shut-down', label: mark('Shut down') },
  { id: 'quit', label: mark('Quit') },
]

/** Sleep and Shut down need systemctl, which a Flatpak doesn't have (flatpak.rs). */
const NOT_IN_FLATPAK: WhenDone[] = ['sleep', 'shut-down']

export function WhenDoneSetting() {
  const [settings, save] = useAutomation()
  const flatpak = useApp((s) => s.info?.flatpak ?? false)
  if (!settings) return null
  const current = settings.whenDone
  const pick = (id: WhenDone) => void save({ ...settings, whenDone: id })
  const offered = flatpak ? WHEN_DONE.filter((w) => !NOT_IN_FLATPAK.includes(w.id)) : WHEN_DONE
  return (
    <div className="setting">
      <div>
        <p className="setting-name" id="when-done-label">
          {t('When everything finishes')}
        </p>
        <p className="muted">
          {current === 'nothing'
            ? t('Fuselane just waits.')
            : t('You get 60 seconds and a notification to cancel first.')}
        </p>
        {flatpak && (
          <p className="muted" data-testid="when-done-flatpak">
            {t("The Flatpak version can't put the computer to sleep or shut it down.")}
          </p>
        )}
      </div>
      <div
        className="segmented"
        role="radiogroup"
        aria-labelledby="when-done-label"
        onKeyDown={(e) => {
          const i = offered.findIndex((w) => w.id === current)
          const step =
            e.key === 'ArrowRight' || e.key === 'ArrowDown'
              ? 1
              : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
                ? -1
                : 0
          if (!step) return
          e.preventDefault()
          const next = offered[(i + step + offered.length) % offered.length]
          if (next) {
            pick(next.id)
            e.currentTarget.querySelector<HTMLButtonElement>(`[data-id="${next.id}"]`)?.focus()
          }
        }}
      >
        {offered.map((w) => (
          <button
            key={w.id}
            data-id={w.id}
            role="radio"
            aria-checked={current === w.id}
            tabIndex={current === w.id ? 0 : -1}
            onClick={() => pick(w.id)}
          >
            {t(w.label)}
          </button>
        ))}
      </div>
    </div>
  )
}

function ToggleSetting({
  name,
  help,
  on,
  onChange,
}: {
  name: string
  help: string
  on: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <div className="setting">
      <div>
        <p className="setting-name">{name}</p>
        <p className="muted">{help}</p>
      </div>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-label={name}
        aria-checked={on}
        onClick={() => onChange(!on)}
      />
    </div>
  )
}

export function KeepAwakeSetting() {
  const [settings, save] = useAutomation()
  if (!settings) return null
  return (
    <ToggleSetting
      name={t('Keep the computer awake')}
      help={t(
        "While something downloads, your computer won't go to sleep. The screen can still turn off.",
      )}
      on={settings.keepAwake}
      onChange={(keepAwake) => void save({ ...settings, keepAwake })}
    />
  )
}

/** One setting with a few choices, as a segmented control (arrow keys move). */
function ChoiceSetting<T extends string>({
  id,
  name,
  help,
  choices,
  value,
  onChange,
}: {
  id: string
  name: string
  help: string
  choices: { id: T; label: string }[]
  value: T
  onChange: (v: T) => void
}) {
  return (
    <div className="setting">
      <div>
        <p className="setting-name" id={`${id}-label`}>
          {name}
        </p>
        <p className="muted">{help}</p>
      </div>
      <div
        className="segmented"
        role="radiogroup"
        aria-labelledby={`${id}-label`}
        onKeyDown={(e) => {
          const i = choices.findIndex((c) => c.id === value)
          const step =
            e.key === 'ArrowRight' || e.key === 'ArrowDown'
              ? 1
              : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
                ? -1
                : 0
          if (!step) return
          e.preventDefault()
          const next = choices[(i + step + choices.length) % choices.length]
          if (next) {
            onChange(next.id)
            e.currentTarget.querySelector<HTMLButtonElement>(`[data-id="${next.id}"]`)?.focus()
          }
        }}
      >
        {choices.map((c) => (
          <button
            key={c.id}
            type="button"
            data-id={c.id}
            role="radio"
            aria-checked={value === c.id}
            tabIndex={value === c.id ? 0 : -1}
            onClick={() => onChange(c.id)}
          >
            {c.label}
          </button>
        ))}
      </div>
    </div>
  )
}

export function NameTakenSetting() {
  const [settings, save] = useAutomation()
  if (!settings) return null
  const help: Record<NameTaken, string> = {
    ask: t('New download asks when a file with the same name is already in the folder.'),
    'keep-both': t('The new file is saved as "name (1)" next to the old one.'),
    replace: /Win/i.test(navigator.platform)
      ? t('The old file goes to the Recycle Bin once the new one is complete.')
      : t('The old file goes to the Trash once the new one is complete.'),
  }
  return (
    <ChoiceSetting<NameTaken>
      id="name-taken"
      name={t('If the name is taken')}
      help={help[settings.nameTaken]}
      choices={[
        { id: 'ask', label: t('Ask') },
        { id: 'keep-both', label: t('Keep both') },
        { id: 'replace', label: t('Replace') },
      ]}
      value={settings.nameTaken}
      onChange={(nameTaken) => void save({ ...settings, nameTaken })}
    />
  )
}

export function AfterDownloadSetting() {
  const [settings, save] = useAutomation()
  if (!settings) return null
  const help: Record<AfterDownload, string> = {
    nothing: t('Finished files stay where they are.'),
    open: t('Each finished file opens with its usual app.'),
    unpack: t('Zip and tar archives unpack into a folder next to them. The archive is kept.'),
  }
  return (
    <ChoiceSetting<AfterDownload>
      id="after-download"
      name={t('When a download finishes')}
      help={help[settings.afterDownload]}
      choices={[
        { id: 'nothing', label: t('Nothing') },
        { id: 'open', label: t('Open it') },
        { id: 'unpack', label: t('Unpack it') },
      ]}
      value={settings.afterDownload}
      onChange={(afterDownload) => void save({ ...settings, afterDownload })}
    />
  )
}

export function LowBatterySetting() {
  const [settings, save] = useAutomation()
  if (!settings) return null
  const help: Record<LowBattery, string> = {
    'keep-going': t('Downloads carry on whatever the battery.'),
    'leave-out-phone': t(
      'Under 20% and unplugged, a phone tethered by cable is left out (it charges from this computer).',
    ),
    pause: t('Under 20% and unplugged, downloads pause and carry on when you plug in.'),
  }
  return (
    <ChoiceSetting<LowBattery>
      id="low-battery"
      name={t('On low battery')}
      help={help[settings.lowBattery]}
      choices={[
        { id: 'keep-going', label: t('Keep going') },
        { id: 'leave-out-phone', label: t('Leave out the phone') },
        { id: 'pause', label: t('Pause') },
      ]}
      value={settings.lowBattery}
      onChange={(lowBattery) => void save({ ...settings, lowBattery })}
    />
  )
}

export function SortSetting() {
  const [settings, save] = useAutomation()
  const info = useApp((s) => s.info)
  if (!settings) return null
  return (
    <ToggleSetting
      name={t('Sort into folders by type')}
      help={t(
        'Finished files go into Video, Music, Documents, Compressed and similar folders inside {folder}. A folder you pick yourself is left alone.',
        { folder: info?.defaultDir ?? t('your downloads folder') },
      )}
      on={settings.sortByType}
      onChange={(sortByType) => void save({ ...settings, sortByType })}
    />
  )
}

export function WindowSettings() {
  const backend = useApp((s) => s.backend)
  const [prefs, setPrefs] = useState<WindowPrefs | null>(null)
  const [status, setStatus] = useState('')
  // The Microsoft Store copy can't start at login yet (store.rs): say so, no dead switch.
  const store = useApp((s) => s.info?.store ?? false)
  useEffect(() => {
    void backend
      ?.windowPrefs()
      .then(setPrefs)
      .catch(() => setPrefs(null))
  }, [backend])
  if (!prefs || !backend) return null
  return (
    <>
      {store ? (
        <div className="setting" data-testid="login-store">
          <div>
            <p className="setting-name">{t('Start at login')}</p>
            <p className="muted">{t("The Microsoft Store version can't start at login yet.")}</p>
          </div>
        </div>
      ) : (
        <div className="setting">
          <div>
            <p className="setting-name">{t('Start at login')}</p>
            <p className="muted">
              {t('Opens quietly in the tray when you sign in, so scheduled downloads run.')}
            </p>
            <p className="muted" role="status">
              {status}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            className="switch"
            aria-label={t('Start at login')}
            aria-checked={prefs.startAtLogin}
            onClick={async () => {
              setStatus('')
              try {
                const on = await backend.setStartAtLogin(!prefs.startAtLogin)
                setPrefs({ ...prefs, startAtLogin: on })
              } catch (e) {
                setStatus(
                  tb((e as { message?: string }).message) ?? t("Couldn't change it. Try again."),
                )
              }
            }}
          />
        </div>
      )}
      <ToggleSetting
        name={t('Keep running when the window closes')}
        help={t(
          'Closing the window leaves Fuselane in the tray and downloads carry on. Quit from the tray menu.',
        )}
        on={prefs.closeToTray}
        onChange={async (on) => {
          const saved = await backend.setCloseToTray(on).catch(() => prefs.closeToTray)
          setPrefs({ ...prefs, closeToTray: saved })
        }}
      />
      <ToggleSetting
        name={t('Catch copied download links')}
        help={t(
          'When you copy a link to a file (a .zip, .iso, video and so on) or a magnet, Fuselane offers to download it. The clipboard is only read on this computer while this is on.',
        )}
        on={prefs.watchClipboard}
        onChange={async (on) => {
          const saved = await backend.setWatchClipboard(on).catch(() => prefs.watchClipboard)
          setPrefs({ ...prefs, watchClipboard: saved })
        }}
      />
    </>
  )
}
