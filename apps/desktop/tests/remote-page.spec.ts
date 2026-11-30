// The remote page for phones (crates/rpc/src/page.html), with Fuselane's answers made
// here. The server's own rules are tested in crates/rpc/tests/rpc.rs.
import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const HTML = readFileSync(new URL('../../../crates/rpc/src/page.html', import.meta.url), 'utf8')
const GB = 1024 ** 3

interface D {
  gid: string
  status: string
  totalLength: string
  completedLength: string
  downloadSpeed: string
  files: { path: string }[]
  errorMessage?: string
}
const d = (gid: string, name: string, status: string, done = 0.5, more: Partial<D> = {}): D => ({
  gid,
  status,
  totalLength: String(2 * GB),
  completedLength: String(2 * GB * done),
  downloadSpeed: status === 'active' ? String(20 * 1024 ** 2) : '0',
  files: [{ path: `/Users/demo/Downloads/${name}` }],
  ...more,
})

async function computer(page: Page, list: D[] = []) {
  const s = {
    secret: 's3cret',
    list,
    calls: [] as [string, unknown[]][],
    down: false,
    slow: 0,
    late: 0,
    no: 0,
    polls: 0,
  }
  await page.route('http://remote.test/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname !== '/jsonrpc') return route.fulfill({ contentType: 'text/html', body: HTML })
    if (s.down) return route.abort()
    const q = route.request().postDataJSON() as { id: number; method: string; params: unknown[] }
    const fail = (message: string) =>
      route.fulfill({ json: { jsonrpc: '2.0', id: q.id, error: { code: 1, message } } })
    const ok = (result: unknown) => route.fulfill({ json: { jsonrpc: '2.0', id: q.id, result } })
    // Held back: the answer is the old secret's, and comes late.
    if (s.no && q.method === 'aria2.pause') {
      await new Promise((r) => setTimeout(r, s.no))
      return fail('Unauthorized')
    }
    if (q.params[0] !== `token:${s.secret}`) return fail('Unauthorized')
    const args = q.params.slice(1)
    if (!/tell|Stat/.test(q.method)) s.calls.push([q.method, args])
    const having = (...st: string[]) => s.list.filter((x) => st.includes(x.status))
    const set = (gid: unknown, status: string) => {
      const x = s.list.find((y) => y.gid === gid)
      if (x) x.status = status
    }
    switch (q.method) {
      case 'aria2.tellActive':
        return ok(having('active'))
      case 'aria2.tellWaiting':
        return ok(having('waiting', 'paused'))
      case 'aria2.tellStopped':
        return ok(having('complete', 'error', 'removed'))
      case 'aria2.getGlobalStat':
        s.polls++
        if (s.late) await new Promise((r) => setTimeout(r, s.late))
        return ok({ downloadSpeed: String(having('active').length * 20 * 1024 ** 2) })
      case 'aria2.pause':
        if (args[0] === 'stuck') return fail('This download can’t be paused.')
        set(args[0], 'paused')
        return ok('OK')
      case 'aria2.unpause':
        set(args[0], 'active')
        return ok('OK')
      case 'aria2.pauseAll':
        for (const x of having('active', 'waiting')) x.status = 'paused'
        return ok('OK')
      case 'aria2.unpauseAll':
        for (const x of having('paused')) x.status = 'active'
        return ok('OK')
      case 'aria2.addUri': {
        if (s.slow) await new Promise((r) => setTimeout(r, s.slow))
        const link = (args[0] as string[])[0] ?? ''
        if (!/^(https?|magnet):/.test(link)) return fail('Only http, https and magnet links work.')
        s.list.unshift(d(`n${s.list.length}`, link.split('/').pop() ?? '', 'active', 0))
        return ok('n')
      }
    }
    return fail('Unknown')
  })
  return s
}
const open = (page: Page, hash = '#secret=s3cret') => page.goto(`http://remote.test/${hash}`)
const some = () => [
  d('a', 'ubuntu-26.04.iso', 'active', 0.62),
  d('b', '<b>notes.pdf', 'paused', 0.8),
  d('c', 'pack.zip', 'waiting', 0),
  d('e', 'Podcast.mp3', 'complete', 1),
  d('f', 'old.zip', 'error', 0.1, { errorMessage: 'The server stopped answering.' }),
]
const row = (page: Page, name: string) => page.locator('.rw', { hasText: name })

test.use({ viewport: { width: 375, height: 700 }, hasTouch: true })

test('the scanned code signs in, leaves the address, and lists downloads by kind', async ({
  page,
}) => {
  await computer(page, some())
  await open(page)
  await expect(page.locator('.rw')).toHaveCount(5)
  expect(page.url()).toBe('http://remote.test/')
  await expect(page.locator('.total')).toContainText('20.0 MB/s')
  await expect(page.locator('.total')).toContainText('1 downloading')
  // (62% + 80% + 0%) of three equal downloads: 28.4 of 60 ticks.
  await expect(page.locator('#ring .on')).toHaveCount(29)
  await expect(row(page, 'ubuntu')).toContainText('20.0 MB/s, 1.2 GB of 2.0 GB')
  await expect(row(page, 'ubuntu').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '62')
  await expect(row(page, 'notes').locator('.nm')).toHaveText('<b>notes.pdf')
  await expect(row(page, 'old.zip')).toContainText('The server stopped answering.')
  await page.getByRole('button', { name: 'Downloading 3' }).click()
  await expect(page.locator('.rw')).toHaveCount(3)
  await page.getByRole('button', { name: 'Finished 2' }).click()
  await expect(page.locator('.rw')).toHaveCount(2)
  // Still signed in after a reload.
  await page.reload()
  await expect(page.locator('.rw')).toHaveCount(5)
})

test('pause, resume, and all of them at once', async ({ page }) => {
  const s = await computer(page, some())
  await open(page)
  // By keyboard: the focus stays on the download's button when it changes.
  await page.getByRole('button', { name: 'Pause ubuntu-26.04.iso' }).press('Enter')
  await expect(page.getByRole('button', { name: 'Resume ubuntu-26.04.iso' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Resume ubuntu-26.04.iso' })).toBeFocused()
  await page.getByRole('button', { name: 'Resume ubuntu-26.04.iso' }).click()
  await page.getByRole('button', { name: 'Pause all' }).click()
  await page.getByRole('button', { name: 'Resume all' }).click()
  await expect(page.getByRole('button', { name: 'Pause all' })).toBeVisible()
  expect(s.calls.map((c) => c[0])).toEqual([
    'aria2.pause',
    'aria2.unpause',
    'aria2.pauseAll',
    'aria2.unpauseAll',
  ])
})

test('a refused action says why', async ({ page }) => {
  await computer(page, [d('stuck', 'live.mp4', 'active')])
  await open(page)
  await page.getByRole('button', { name: 'Pause live.mp4' }).click()
  await expect(page.locator('#msg')).toHaveText('This download can’t be paused.')
  await expect(page.getByRole('button', { name: 'Pause live.mp4' })).toBeEnabled()
})

test('a link is added once; a wrong or empty one says so and stays', async ({ page }) => {
  const s = await computer(page)
  s.slow = 400
  await open(page)
  await expect(page.getByText('Nothing here')).toBeVisible()
  const box = page.getByLabel('Link to download')
  const add = page.getByRole('button', { name: 'Add' })
  await add.click()
  await expect(page.locator('#msg')).toHaveText('Paste a link first.')
  await expect(box).toBeFocused()
  await box.fill('ftp:/nope')
  await add.click()
  await expect(page.locator('#msg')).toContainText('Only http')
  await expect(box).toHaveValue('ftp:/nope')
  await box.fill('https://example.org/a.iso')
  await box.press('Enter')
  await expect(add).toBeDisabled()
  await box.press('Enter')
  await expect(row(page, 'a.iso')).toBeVisible()
  await expect(box).toHaveValue('')
  expect(
    s.calls.filter((c) => (c[1][0] as string[])[0] === 'https://example.org/a.iso'),
  ).toHaveLength(1)
})

test('a wrong secret asks again; signing in by hand works', async ({ page }) => {
  const s = await computer(page, some())
  await open(page, '#secret=wrong')
  await expect(page.getByRole('alert')).toContainText('didn’t work')
  await expect(page.locator('.app')).toBeHidden()
  await page.getByRole('button', { name: 'Connect' }).click()
  await expect(page.getByRole('alert')).toContainText('Type the secret first')
  await page.getByLabel('Secret').fill('s3cret')
  await page.getByRole('button', { name: 'Connect' }).click()
  await expect(page.locator('.rw')).toHaveCount(5)
  // Changed in Settings meanwhile: asked again, the list gone.
  s.secret = 'new'
  await expect(page.getByRole('alert')).toContainText('didn’t work')
  await expect(page.locator('.app')).toBeHidden()
})

test('the computer gone and back', async ({ page }) => {
  const s = await computer(page, some())
  await open(page)
  await expect(page.locator('.rw')).toHaveCount(5)
  s.down = true
  await expect(page.locator('.total')).toContainText('Offline', { timeout: 12_000 })
  await page.getByLabel('Link to download').fill('https://example.org/b.iso')
  await page.getByRole('button', { name: 'Add' }).click()
  await expect(page.locator('#msg')).toContainText('can’t be reached')
  await expect(page.getByLabel('Link to download')).toHaveValue('https://example.org/b.iso')
  s.down = false
  await expect(page.locator('.total')).toContainText('MB/s', { timeout: 8000 })
})

test('a late no to an old secret leaves the new one alone', async ({ page }) => {
  const s = await computer(page, some())
  await open(page)
  await expect(page.locator('.rw')).toHaveCount(5)
  s.no = 1500
  await page.getByRole('button', { name: 'Pause ubuntu-26.04.iso' }).click()
  s.secret = 'new'
  await expect(page.getByRole('alert')).toContainText('didn’t work')
  await page.getByLabel('Secret').fill('new')
  await page.getByRole('button', { name: 'Connect' }).click()
  await expect(page.locator('.rw')).toHaveCount(5)
  await page.waitForTimeout(2500)
  await expect(page.locator('.app')).toBeVisible()
})

test('coming back to the tab again and again never piles up polling', async ({ page }) => {
  const s = await computer(page, some())
  await open(page)
  await expect(page.locator('.rw')).toHaveCount(5)
  s.late = 300
  for (let i = 0; i < 6; i++) {
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.waitForTimeout(40)
  }
  await page.waitForTimeout(2500)
  s.polls = 0
  await page.waitForTimeout(6000)
  expect(s.polls).toBeGreaterThan(0)
  expect(s.polls).toBeLessThanOrEqual(4)
})

for (const scheme of ['light', 'dark'] as const)
  test(`passes axe in ${scheme}, signed in and out`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'one engine is enough for axe')
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await computer(page, some())
    const bad = async () =>
      (await new AxeBuilder({ page }).analyze()).violations.map(
        (v) => `${v.id}: ${v.nodes[0]?.html}`,
      )
    await open(page, '')
    await expect(page.getByRole('button', { name: 'Connect' })).toBeVisible()
    expect(await bad()).toEqual([])
    await page.getByLabel('Secret').fill('s3cret')
    await page.getByRole('button', { name: 'Connect' }).click()
    await expect(page.locator('.rw')).toHaveCount(5)
    expect(await bad()).toEqual([])
    await page.getByRole('button', { name: 'About this page' }).click()
    await expect(page.getByRole('dialog')).toContainText('isn’t encrypted')
  })

for (const [w, h] of [
  [320, 560],
  [375, 700],
  [740, 360],
  [820, 1040],
  [1180, 780],
] as const)
  test(`fits ${w} by ${h}, with the add box in reach`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h })
    await computer(page, [
      ...some(),
      d('z', `${'very-long-name'.repeat(12)}.zip`, 'error', 0.1, { errorMessage: 'x'.repeat(200) }),
    ])
    await open(page)
    await expect(page.locator('.rw')).toHaveCount(6)
    const over = await page.evaluate(
      () =>
        [...document.querySelectorAll('.app *')].filter(
          (e) => e.getBoundingClientRect().right > innerWidth + 1,
        ).length,
    )
    expect(over).toBe(0)
    await expect(page.getByRole('button', { name: 'Add' })).toBeInViewport({ ratio: 1 })
  })
