// The page phones open (crates/nearby/src/phone.html), with the computer's answers
// made here. The server's own rules are tested in crates/nearby/tests/web.rs.
import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const HTML = readFileSync(new URL('../../../crates/nearby/src/phone.html', import.meta.url), 'utf8')
  .replaceAll('{{base}}', '/p/abc')
  .replaceAll('{{computer}}', 'Studio &lt;Mac&gt;')

const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

interface Msg {
  n: number
  from: 'pc' | 'me'
  text: string
  at: number
}

/** A computer that answers like `web.rs`. */
async function computer(page: Page) {
  const s = {
    joined: false,
    joins: 0,
    chat: 0,
    status: 200,
    down: false,
    name: 'iPhone',
    files: [] as { id: string; name: string; size: number }[],
    sent: [] as { id: string; name: string; size: number; as?: string | null }[],
    batches: [] as (string | null)[],
    loseUpload: false,
    slowPoll: 0,
    messages: [] as Msg[],
    uploads: [] as string[],
    uploadStatus: 200,
    slow: 0,
    slowJoin: 0,
    textIds: [] as string[],
    loseReply: false,
    textStatus: 200,
  }
  await page.route('**/p/abc**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.slice('/p/abc'.length)
    const json = (v: unknown) => route.fulfill({ json: v })
    if (path === '') return route.fulfill({ contentType: 'text/html', body: HTML })
    if (s.down) return route.abort()
    if (s.status !== 200) return route.fulfill({ status: s.status, body: 'over' })
    if (path === '/join') {
      if (s.slowJoin) await new Promise((r) => setTimeout(r, s.slowJoin))
      s.joins++
      const fresh = !s.joined
      s.joined = true
      return json({ name: s.name, model: 'iPhone', new: fresh })
    }
    if (!s.joined) return route.fulfill({ status: 401, body: 'Open the page first.' })
    if (path === '/poll') {
      const wait = s.slowPoll
      s.slowPoll = 0
      const files = [...s.files]
      const after = Number(url.searchParams.get('after'))
      if (wait) await new Promise((done) => setTimeout(done, wait))
      return json({
        name: s.name,
        model: 'iPhone',
        files,
        sent: s.sent,
        chat: s.chat,
        messages: s.messages.filter((m) => m.n > after),
      })
    }
    if (path === '/name') {
      s.name = `${(route.request().postDataJSON() as { name: string }).name}'s iPhone`
      return json({ name: s.name })
    }
    if (path === '/text') {
      s.textIds.push(url.searchParams.get('id') ?? '')
      if (s.loseReply) return route.abort()
      if (s.textStatus !== 200)
        return route.fulfill({ status: s.textStatus, body: 'The computer said no.' })
      const m: Msg = {
        n: s.messages.length + 1,
        from: 'me',
        text: route.request().postData() ?? '',
        at: Date.now(),
      }
      s.messages.push(m)
      return json(m)
    }
    if (path === '/upload') {
      const name = url.searchParams.get('name') ?? ''
      s.uploads.push(name)
      s.batches.push(url.searchParams.get('batch'))
      if (s.slow) await new Promise((r) => setTimeout(r, s.slow))
      if (s.uploadStatus !== 200)
        return route.fulfill({ status: s.uploadStatus, body: 'The computer stopped this file.' })
      const f = { id: `s${s.sent.length}`, name, size: 2000, as: url.searchParams.get('as') }
      s.sent.unshift(f)
      if (s.loseUpload) {
        s.loseUpload = false
        return route.abort()
      }
      return json(f)
    }
    if (path.startsWith('/view/')) return route.fulfill({ contentType: 'image/png', body: PIXEL })
    return route.fulfill({ status: 404, body: 'Not found' })
  })
  return s
}

type Computer = Awaited<ReturnType<typeof computer>>
const says = (s: Computer, text: string) =>
  s.messages.push({ n: s.messages.length + 1, from: 'pc', text, at: Date.now() })

async function open(page: Page, skip = true) {
  await page.goto('/p/abc')
  const ask = page.getByRole('dialog', { name: 'Your name' })
  await expect(ask).toBeVisible()
  if (skip) await ask.getByRole('button', { name: 'Skip' }).click()
  return ask
}
const photos = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    name: `IMG_${i}.jpg`,
    mimeType: 'image/jpeg',
    buffer: Buffer.alloc(2000),
  }))

test.use({ viewport: { width: 375, height: 700 }, hasTouch: true })

test('a new phone can say its name, and it shows how it looks', async ({ page }) => {
  const s = await computer(page)
  const ask = await open(page, false)
  await expect(ask).toContainText('Shows as iPhone')
  await expect(ask.getByRole('button', { name: 'Save' })).toBeDisabled()
  await ask.getByRole('textbox').fill('Arsh')
  await expect(ask).toContainText('Arsh’s iPhone')
  await ask.getByRole('button', { name: 'Save' }).click()
  await expect(ask).toBeHidden()
  await page.getByRole('button', { name: 'About this page' }).click()
  await expect(page.getByRole('dialog', { name: 'About this page' })).toContainText("Arsh's iPhone")
  // Opened again it's the same phone, and isn't asked again.
  await page.reload()
  await expect(page.getByText('Connected').first()).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(s.joins).toBe(1)
})

test('photos go one after another on the same page, and show as tiles', async ({ page }) => {
  const s = await computer(page)
  await open(page)
  const buttons = page.locator('.act')
  await page.setInputFiles('#in-photos', [
    ...photos(2),
    { name: 'real.png', mimeType: 'image/png', buffer: PIXEL },
  ])
  await expect(page.getByText('3 files sent')).toBeVisible()
  expect(s.uploads).toEqual(['IMG_0.jpg', 'IMG_1.jpg', 'real.png'])
  // Never another page: the buttons stay, and the ring says it only for a moment.
  for (const name of ['Send photos', 'Files', 'Camera'])
    await expect(buttons.getByRole('button', { name })).toBeVisible()
  await expect(page.locator('#hero').getByRole('heading', { name: 'Studio <Mac>' })).toBeVisible()
  await expect(page.locator('.tl')).toHaveCount(3)
  const real = page.locator('.tl', { hasText: 'real.png' })
  await expect(real.locator('img')).toHaveAttribute('src', /^data:image\/jpeg/)
  await expect(real.getByRole('link', { name: 'View real.png' })).toHaveAttribute('href', /^blob:/)
  // One that isn't a picture after all keeps its icon.
  await expect(page.locator('.tl', { hasText: 'IMG_0.jpg' }).locator('img')).toHaveCount(0)
})

test('a stop on the computer keeps the rest to send, or can be dismissed', async ({ page }) => {
  const s = await computer(page)
  await open(page)
  s.uploadStatus = 400
  await page.setInputFiles('#in-files', photos(2))
  await expect(page.getByText('The computer stopped this file. 0 of 2 sent.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Camera' })).toBeVisible()
  s.uploadStatus = 200
  s.uploads.length = 0
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText('2 files sent')).toBeVisible()
  expect(s.uploads).toEqual(['IMG_0.jpg', 'IMG_1.jpg'])
  s.uploadStatus = 400
  await page.setInputFiles('#in-files', photos(1))
  await page.getByRole('button', { name: 'Dismiss' }).click()
  await expect(page.getByRole('button', { name: 'Send photos' })).toBeVisible()
})

test('files a stop left behind stay when something else is sent', async ({ page }) => {
  const s = await computer(page)
  await open(page)
  s.uploadStatus = 400
  await page.setInputFiles('#in-photos', photos(2))
  await expect(page.getByText('0 of 2 sent.')).toBeVisible()
  s.uploadStatus = 200
  s.uploads.length = 0
  await page.setInputFiles('#in-files', [
    { name: 'other.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(10) },
  ])
  await expect(page.locator('.tl', { hasText: 'other.pdf' })).toContainText('Sent')
  expect(s.uploads).toEqual(['other.pdf'])
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText('2 files sent')).toBeVisible()
  expect(s.uploads).toEqual(['other.pdf', 'IMG_0.jpg', 'IMG_1.jpg'])
})

test('picking more while sending queues it', async ({ page }) => {
  const s = await computer(page)
  s.slow = 500
  await open(page)
  await page.setInputFiles('#in-photos', photos(1))
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible()
  await page.setInputFiles('#in-files', [
    { name: 'later.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(10) },
  ])
  await expect(page.locator('.tl', { hasText: 'later.pdf' })).toContainText('Sent')
  expect(s.uploads).toEqual(['IMG_0.jpg', 'later.pdf'])
})

test('a file whose answer got lost is not sent again', async ({ page }) => {
  const s = await computer(page)
  await open(page)
  s.loseUpload = true
  await page.setInputFiles('#in-files', photos(2))
  await expect(page.getByText('0 of 2 sent.')).toBeVisible()
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText('2 files sent')).toBeVisible()
  expect(s.uploads).toEqual(['IMG_0.jpg', 'IMG_1.jpg'])
  // The same file picked anew is sent: it was asked for.
  await page.setInputFiles('#in-files', photos(1))
  await expect.poll(() => s.uploads.length).toBe(3)
})

test('selections picked while sending stay apart, also after one failed', async ({ page }) => {
  const s = await computer(page)
  s.slow = 600
  await open(page)
  await page.setInputFiles('#in-photos', photos(2))
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible()
  for (const name of ['a.pdf', 'b.pdf'])
    await page.setInputFiles('#in-files', [
      { name, mimeType: 'application/pdf', buffer: Buffer.alloc(10) },
    ])
  s.uploadStatus = 400
  await expect(page.getByText('0 of 4 sent.')).toBeVisible()
  s.uploadStatus = 200
  s.slow = 0
  s.uploads.length = 0
  s.batches.length = 0
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect.poll(() => s.uploads).toEqual(['IMG_0.jpg', 'IMG_1.jpg', 'a.pdf', 'b.pdf'])
  expect(s.batches[0]).toBe(s.batches[1])
  expect(new Set(s.batches).size).toBe(3)
})

test('an outdated answer never replaces newer files', async ({ page }) => {
  const s = await computer(page)
  await open(page)
  await expect(page.getByText('Connected').first()).toBeVisible()
  s.slowPoll = 2000 // the next answer is of now, and comes late
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.waitForTimeout(200)
  s.files = [{ id: 'o1', name: 'new.pdf', size: 10 }]
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  const tile = page.locator('.tl', { hasText: 'new.pdf' })
  await expect(tile).toBeVisible()
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(150)
    expect(await tile.count()).toBe(1)
  }
})

test('the chat: new messages, copy, long ones fold, and nothing in them is run', async ({
  page,
}) => {
  const s = await computer(page)
  says(s, 'Meet us here')
  says(s, '<img src=x onerror="document.title=1"> https://x.example/?a=1&b=2 javascript:alert(1)')
  says(s, 'word '.repeat(80))
  await open(page)
  const chat = page.getByRole('button', { name: /^Chat/ })
  await expect(chat).toContainText('3 new')
  await chat.click()
  const log = page.getByRole('log')
  await expect(log.locator('.m')).toHaveCount(3)
  await expect(log.locator('img')).toHaveCount(0)
  await expect(log.locator('a')).toHaveCount(1)
  await expect(log.locator('a')).toHaveAttribute('href', 'https://x.example/?a=1&b=2')
  await log.getByRole('button', { name: 'More' }).click()
  await expect(log.getByRole('button', { name: 'Less' })).toBeVisible()
  await log.getByRole('button', { name: 'Copy message' }).first().click()
  await expect(log.getByRole('button', { name: 'Copied' })).toHaveCount(1)
  // Sent; then refused, with the reason, and sent again.
  await page.getByRole('textbox', { name: 'Message' }).fill('On the way')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(log.locator('.m.me')).toContainText('On the way')
  s.textStatus = 413
  await page.getByRole('textbox', { name: 'Message' }).fill('again')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(log).toContainText('Not sent. The computer said no.')
  s.textStatus = 200
  await log.getByRole('button', { name: 'Send again' }).click()
  await expect(log.locator('.m.bad')).toHaveCount(0)
  await expect(log.locator('.m.me')).toHaveCount(2)
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByRole('button', { name: /^Chat/ })).not.toContainText('new')
})

test('with the keyboard up, the chat fills what can be seen and nothing shows behind it', async ({
  page,
}) => {
  // iOS: the keyboard shrinks and moves the visible part, not the page.
  await page.addInitScript(() => {
    const vv = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0 })
    Object.defineProperty(window, 'visualViewport', { value: vv })
  })
  const s = await computer(page)
  says(s, 'Hello')
  await open(page)
  await page.getByRole('button', { name: /^Chat/ }).click()
  const move = (height: number, offsetTop: number, event: string) =>
    page.evaluate(
      ([h, t, e]) => {
        const vv = window.visualViewport as unknown as EventTarget
        Object.assign(vv, { height: h, offsetTop: t })
        vv.dispatchEvent(new Event(e as string))
      },
      [height, offsetTop, event] as const,
    )
  const box = async () => (await page.locator('.chatv').boundingBox())!
  for (const [h, t, e] of [
    [360, 0, 'resize'],
    [360, 240, 'scroll'],
    [360, 120, 'scroll'],
    [700, 0, 'resize'],
  ] as const) {
    await move(h, t, e)
    await page.waitForTimeout(300)
    const b = await box()
    expect([Math.round(b.y), Math.round(b.height)]).toEqual([t, h])
    const say = (await page.getByRole('textbox', { name: 'Message' }).boundingBox())!
    expect(say.y + say.height).toBeLessThanOrEqual(t + h)
  }
  await expect(page.locator('#hero')).toBeHidden()
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.locator('#hero')).toBeVisible()
})

test('a long chat keeps only its newest messages', async ({ page }) => {
  const s = await computer(page)
  for (let i = 0; i < 190; i++) says(s, `m${i}`)
  await open(page)
  await page.getByRole('button', { name: /^Chat/ }).click()
  await expect(page.getByRole('log').locator('.m')).toHaveCount(190)
  for (let i = 190; i < 230; i++) says(s, `m${i}`)
  await expect(page.getByRole('log').locator('.m').last()).toContainText('m229')
  await expect(page.getByRole('log').locator('.m')).toHaveCount(200)
})

test('more than 64 KB is stopped before it is sent', async ({ page }) => {
  await computer(page)
  await open(page)
  await page.getByRole('button', { name: /^Chat/ }).click()
  await page.getByRole('textbox', { name: 'Message' }).fill('é'.repeat(40_000))
  await expect(page.getByText('Up to 64 KB fits here')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
})

test('received and sent files are tiles by kind, with View where a browser can show them', async ({
  page,
}) => {
  const s = await computer(page)
  s.files = [
    { id: 'o1', name: '<b>a"b</b>.pdf', size: 2_100_000 },
    { id: 'o2', name: 'assets.zip', size: 10 },
    { id: 'o3', name: 'photo.jpg', size: 10 },
    { id: 'o4', name: 'huge.jpg', size: 200 << 20 },
  ]
  s.sent = [{ id: 's9', name: 'earlier.mov', size: 5 }]
  await open(page)
  await expect(page.locator('.tl')).toHaveCount(5)
  const pdf = page.locator('.tl', { hasText: '.pdf' })
  await expect(pdf.locator('.nm')).toHaveText('<b>a"b</b>.pdf')
  await expect(pdf.locator('.pic')).toHaveClass(/k-pdf/)
  await expect(pdf.getByRole('link', { name: /^View/ })).toHaveAttribute('href', '/p/abc/view/o1')
  await expect(pdf.getByRole('link', { name: /^Save/ })).toHaveAttribute('href', '/p/abc/file/o1')
  const zip = page.locator('.tl', { hasText: 'assets.zip' })
  await expect(zip.getByRole('link', { name: /^View/ })).toHaveCount(0)
  await expect(zip.getByRole('link', { name: /^Save/ })).toBeVisible()
  await expect(page.locator('.tl', { hasText: 'photo.jpg' }).locator('img')).toBeVisible()
  await expect(page.locator('.tl', { hasText: 'huge.jpg' }).locator('img')).toHaveCount(0)
  // Sent before a reload: listed, with nothing here to look at.
  await expect(page.locator('.tl', { hasText: 'earlier.mov' }).getByRole('link')).toHaveCount(0)
  await page.getByRole('button', { name: 'Sent 1' }).click()
  await expect(page.locator('.tl')).toHaveCount(1)
  await page.getByRole('button', { name: 'Received 4' }).click()
  await expect(page.locator('.tl')).toHaveCount(4)
})

test('many files fold', async ({ page }) => {
  const s = await computer(page)
  s.files = Array.from({ length: 20 }, (_, i) => ({ id: `o${i}`, name: `IMG_${i}.heic`, size: 9 }))
  await open(page)
  await expect(page.locator('.tl')).toHaveCount(8)
  await page.getByRole('button', { name: 'Show all 20 files' }).click()
  await expect(page.locator('.tl')).toHaveCount(20)
})

test('the computer gone, back again, removed, ended', async ({ page }) => {
  const s = await computer(page)
  await open(page)
  await expect(page.getByText('Connected').first()).toBeVisible()
  s.down = true
  await expect(page.getByRole('heading', { name: 'Can’t reach Studio <Mac>' })).toBeVisible({
    timeout: 12_000,
  })
  s.down = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('button', { name: 'Send photos' })).toBeVisible()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.getByRole('button', { name: /^Chat/ }).click()
  s.status = 410
  await expect(page.getByRole('heading', { name: 'Studio <Mac> removed this phone' })).toBeVisible()
  await page.evaluate(() => window.visualViewport?.dispatchEvent(new Event('resize')))
  expect(errors).toEqual([])
  s.status = 404
  await page.reload()
  await expect(page.getByRole('heading', { name: 'This page has ended' })).toBeVisible()
})

test('a phone the computer let go joins again, with nothing from before', async ({ page }) => {
  const s = await computer(page)
  says(s, 'old news')
  await open(page)
  await expect(page.getByText('old news').first()).toBeVisible()
  s.joined = false
  s.messages = []
  await expect(page.getByRole('dialog', { name: 'Your name' })).toBeVisible({ timeout: 8000 })
  expect(s.joins).toBe(2)
  await page.getByRole('button', { name: 'Skip' }).click()
  await expect(page.getByText('old news')).toHaveCount(0)
  await expect(page.getByText('Connected').first()).toBeVisible()
})

test('put together with what it was before, the whole chat is read again', async ({ page }) => {
  const s = await computer(page)
  s.messages.push({ n: 9, from: 'pc', text: 'newer', at: Date.now() })
  await open(page)
  await page.getByRole('button', { name: /^Chat/ }).click()
  await expect(page.locator('.m')).toHaveCount(1)
  s.messages.unshift({ n: 3, from: 'me', text: 'from before', at: Date.now() - 9e5 })
  s.chat = 1
  await expect(page.locator('.m')).toHaveCount(2)
  await expect(page.locator('.m').first()).toContainText('from before')
})

test('it joins once even when asked again meanwhile', async ({ page }) => {
  const s = await computer(page)
  s.slowJoin = 800
  await page.goto('/p/abc')
  await page.waitForTimeout(200)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.getByRole('dialog', { name: 'Your name' })).toBeVisible()
  await page.waitForTimeout(600)
  expect(s.joins).toBe(1)
})

test('a message whose answer was lost keeps its id when sent again', async ({ page }) => {
  const s = await computer(page)
  await open(page)
  await page.getByRole('button', { name: /^Chat/ }).click()
  s.loseReply = true
  await page.getByRole('textbox', { name: 'Message' }).fill('once')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.getByText('Not sent')).toBeVisible()
  s.loseReply = false
  await page.getByRole('button', { name: 'Send again' }).click()
  await expect(page.locator('.m.bad')).toHaveCount(0)
  expect(s.textIds).toHaveLength(2)
  expect(s.textIds[0]).toBeTruthy()
  expect(s.textIds[0]).toBe(s.textIds[1])
})

test('a computer that stops answering is noticed', async ({ page }) => {
  await page.clock.install()
  const s = await computer(page)
  await open(page)
  await expect(page.getByText('Connected').first()).toBeVisible()
  expect(s.joins).toBe(1)
  await page.route('**/p/abc/poll**', () => {}) // never answered
  for (let i = 0; i < 4; i++) {
    await page.clock.runFor(9000)
    await page.waitForTimeout(50)
  }
  await expect(page.getByRole('heading', { name: /reach Studio/ })).toBeVisible()
})

test('an upload that stops moving is given up after a minute, to send again', async ({ page }) => {
  await page.clock.install()
  const s = await computer(page)
  await open(page)
  await page.route('**/p/abc/upload**', () => {}) // never answered
  await page.setInputFiles('#in-files', photos(1))
  await expect(page.getByText('It stopped moving.')).toHaveCount(0)
  for (let i = 0; i < 8; i++) {
    await page.clock.runFor(9000)
    await page.waitForTimeout(50)
  }
  await expect(page.getByText('It stopped moving.')).toBeVisible()
  await page.unroute('**/p/abc/upload**')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect.poll(() => s.uploads.length).toBe(1)
})

test('on a tablet, arrows move between Files and Chat', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1040 })
  await computer(page)
  await open(page)
  await page.getByRole('tab', { name: 'Files' }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tab', { name: 'Files' })).toHaveAttribute('tabindex', '-1')
})

test('without cookies it says so and stops asking', async ({ page }) => {
  const s = await computer(page)
  await page.route('**/p/abc/poll**', (r) => r.fulfill({ status: 401, body: 'no' }))
  await page.goto('/p/abc')
  await expect(page.getByRole('heading', { name: 'Cookies are off' })).toBeVisible()
  expect(s.joins).toBe(1)
})

for (const scheme of ['light', 'dark'] as const)
  test(`passes axe in ${scheme}, home and chat`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'one engine is enough for axe')
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    const s = await computer(page)
    says(s, 'Hello')
    s.files = [{ id: 'o1', name: 'a.pdf', size: 1 }]
    await open(page)
    await expect(page.locator('.tl')).toHaveCount(1)
    const bad = async () =>
      (await new AxeBuilder({ page }).analyze()).violations.map(
        (v) => `${v.id}: ${v.nodes[0]?.html}`,
      )
    expect(await bad()).toEqual([])
    await page.getByRole('button', { name: /^Chat/ }).click()
    expect(await bad()).toEqual([])
  })

for (const [w, h] of [
  [320, 560],
  [375, 700],
  [740, 360],
  [820, 1040],
  [1180, 780],
] as const)
  test(`fits ${w} by ${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h })
    const s = await computer(page)
    s.name = 'x'.repeat(40)
    says(s, 'y'.repeat(300))
    s.files = [{ id: 'o1', name: `${'z'.repeat(120)}.zip`, size: 1 }]
    await open(page)
    await expect(page.locator('.tl')).toHaveCount(1)
    const wide = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    expect(await wide()).toBeLessThanOrEqual(0)
    await page.evaluate(() => (location.hash = 'chat'))
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeInViewport()
    expect(await wide()).toBeLessThanOrEqual(0)
  })
