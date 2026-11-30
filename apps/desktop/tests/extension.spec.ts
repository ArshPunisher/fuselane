import { expect, test, type Page } from '@playwright/test'

// The Browser extension page (BROWSER-EXTENSION.md §7): which browsers have the
// extension, adding it from the app, and where browser downloads go.

test.beforeEach(async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push(e.message))
  ;(page as Page & { errors: string[] }).errors = errors
})
test.afterEach(async ({ page }) => {
  expect((page as Page & { errors: string[] }).errors).toEqual([])
})

const opens = (page: Page) =>
  page.evaluate(() => (window as unknown as { __demoBrowserOpens: string[] }).__demoBrowserOpens)

async function openPage(page: Page, query = '') {
  await page.goto(`/${query}`)
  await page.getByRole('button', { name: 'Extension' }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Browser extension' })).toBeVisible()
  return page.getByRole('list', { name: 'Your browsers' })
}

test('each browser shows its state and the one thing to do next', async ({ page }) => {
  const list = await openPage(page)
  const chrome = list.locator('[data-browser="chrome"]')
  await expect(chrome).toContainText('Connected')
  await expect(chrome).toContainText('version 0.3.0')
  await expect(chrome.getByRole('button')).toHaveCount(0)
  const edge = list.locator('[data-browser="edge"]')
  await expect(edge).toContainText('Not added')
  const firefox = list.locator('[data-browser="firefox"]')
  await expect(firefox).toContainText('Turned off')

  // Turning it back on opens Firefox's own extensions page, not the store.
  await firefox.getByRole('button', { name: 'Turn on' }).click()
  expect(await opens(page)).toEqual(['firefox:extensions'])

  // Adding it opens Edge at its store page; the page notices once it's there.
  await edge.getByRole('button', { name: 'Add to Microsoft Edge' }).click()
  expect(await opens(page)).toEqual(['firefox:extensions', 'edge:store'])
  await expect(edge).toContainText('Connected', { timeout: 8000 })
  await expect(edge.getByRole('button')).toHaveCount(0)
})

test('buttons say Add, and pills and buttons each line up in one column', async ({ page }) => {
  for (const width of [360, 800, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    const list = await openPage(page)
    // The short label is what shows; the name still says which browser.
    const add = list.getByRole('button', { name: 'Add to Microsoft Edge' })
    await expect(add).toHaveText('Add')
    await expect(list.getByRole('button', { name: 'Turn on in Firefox' })).toBeVisible()
    // Where they rest: a page slides in as it opens.
    await page
      .locator('.page')
      .evaluate((e) => Promise.all(e.getAnimations().map((m) => m.finished)))
    const boxes = await list.locator('.ext-browser').evaluateAll((rows) =>
      rows.map((r) => {
        const chip = r.querySelector('.ext-chip')!.getBoundingClientRect()
        const action = r.querySelector('.ext-browser-action')!.getBoundingClientRect()
        const btn = r.querySelector('.ext-browser-action .btn')
        return {
          chip: Math.round(chip.left),
          action: [Math.round(action.left), Math.round(action.right)],
          button: btn ? Math.round(btn.getBoundingClientRect().width) : null,
          clipped: btn ? btn.scrollWidth > btn.clientWidth : false,
        }
      }),
    )
    expect(new Set(boxes.map((b) => b.chip)).size, `pills at ${width}px`).toBe(1)
    expect(new Set(boxes.map((b) => b.action.join())).size, `buttons at ${width}px`).toBe(1)
    const widths = boxes.flatMap((b) => (b.button === null ? [] : [b.button]))
    expect(widths.length).toBe(2)
    expect(new Set(widths).size, `same width at ${width}px`).toBe(1)
    expect(boxes.some((b) => b.clipped)).toBe(false)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
})

test('where browser downloads go: everything to Fuselane, or none', async ({ page }) => {
  await openPage(page)
  const group = page.getByRole('radiogroup', { name: 'Where browser downloads go' })
  await expect(group.getByRole('radio')).toHaveCount(2)
  await expect(group.getByRole('radio', { name: /Everything to Fuselane/ })).toBeChecked()

  await group.getByRole('radio', { name: /Keep downloads in the browser/ }).check()
  // Leaving the page and coming back reads the saved setting.
  await page.getByRole('button', { name: 'Settings' }).first().click()
  await page.getByRole('button', { name: 'Extension' }).first().click()
  await expect(group.getByRole('radio', { name: /Keep downloads in the browser/ })).toBeChecked()

  await group.getByRole('radio', { name: /Everything to Fuselane/ }).check()
  await page.getByRole('button', { name: 'Settings' }).first().click()
  await page.getByRole('button', { name: 'Extension' }).first().click()
  await expect(group.getByRole('radio', { name: /Everything to Fuselane/ })).toBeChecked()
})

test('no browser found: says which ones work, and Downloads asks nothing', async ({ page }) => {
  await page.goto('/?browsers=none')
  await expect(page.getByRole('button', { name: 'Feeds', exact: true })).toBeVisible()
  await expect(page.getByTestId('extension-nudge')).toHaveCount(0)
  await page.getByRole('button', { name: 'Extension' }).first().click()
  await expect(page.getByText('No supported browser found.')).toBeVisible()
})

test('Downloads offers the extension until it is added or dismissed', async ({ page }) => {
  await page.goto('/?browsers=missing')
  const nudge = page.getByTestId('extension-nudge')
  await expect(nudge).toContainText('downloads from your browser come here')
  await nudge.getByRole('button', { name: 'Add to Chrome' }).click()
  expect(await opens(page)).toEqual(['chrome:store'])
  await expect(page.getByRole('heading', { level: 1, name: 'Browser extension' })).toBeVisible()

  await page.goto('/?browsers=missing')
  await page.getByTestId('extension-nudge').getByRole('button', { name: 'Not now' }).click()
  await expect(page.getByTestId('extension-nudge')).toHaveCount(0)
  // Dismissed stays dismissed.
  await page.reload()
  await expect(page.getByRole('button', { name: 'Feeds', exact: true })).toBeVisible()
  await expect(page.getByTestId('extension-nudge')).toHaveCount(0)
})

test('with the extension on somewhere, Downloads stays quiet', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Feeds', exact: true })).toBeVisible()
  await expect(page.getByTestId('extension-nudge')).toHaveCount(0)
})

test('at 375 px every tab label fits and the page never scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 })
  await page.goto('/')
  await page.getByRole('button', { name: 'Extension' }).last().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Browser extension' })).toBeVisible()
  const cut = await page
    .locator('.nav-tabs .nav-label')
    .evaluateAll((els) =>
      els.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent),
    )
  expect(cut).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
