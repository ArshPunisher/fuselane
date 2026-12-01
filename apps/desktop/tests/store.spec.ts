import { expect, test, type Page } from '@playwright/test'

// The app from the Microsoft Store (?store=1 in the demo backend; store.rs in the app):
// the Store updates it, and it has no videos from pages, no start at login and no extension.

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

async function openDialog(page: Page) {
  await page.getByRole('button', { name: 'New download' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New download' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function noSideways(page: Page) {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  )
  expect(wide).toBe(false)
}

const NOTE_EXTENSION =
  "The browser extension can't talk to the Microsoft Store version yet; use the installer from fuselane.app for it."

test('the Store copy never offers an update: no banner, and Settings says where they come from', async ({
  page,
}) => {
  // update=1 would offer one outside the Store copy.
  await page.goto('/?empty=1&update=1&store=1')
  await page.waitForTimeout(800) // past the launch check
  await expect(page.locator('.update-banner')).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByTestId('updates-store')).toContainText(
    'Updates come through the Microsoft Store.',
  )
  await expect(page.getByRole('button', { name: 'Check for updates' })).toHaveCount(0)
})

test('outside the Store copy nothing about it shows', async ({ page }) => {
  await page.goto('/?empty=1&update=1')
  await expect(page.locator('.update-banner')).toBeVisible()
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('button', { name: /Check (for updates|again)/ })).toBeVisible()
  for (const id of ['updates-store', 'extension-store', 'login-store']) {
    await expect(page.getByTestId(id)).toHaveCount(0)
  }
  await expect(page.getByTestId('helper-licences')).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Start at login' })).toBeVisible()
  const dialog = await openDialog(page)
  await dialog.getByLabel('Link').fill('https://www.youtube.com/watch?v=aqz-KE-bpKQ')
  await expect(dialog.getByRole('button', { name: 'Get the video from this page' })).toBeVisible()
  await expect(dialog.getByTestId('videos-store')).toHaveCount(0)
})

test('the Store copy says the browser extension cannot reach it, in Settings and the welcome', async ({
  page,
}) => {
  await page.goto('/?empty=1&store=1')
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByTestId('extension-store')).toContainText(NOTE_EXTENSION)
  await page.getByRole('button', { name: 'Show it again' }).click()
  const welcome = page.getByRole('dialog')
  await expect(welcome).toBeVisible()
  // The tips are on a later step of the tour (and the extension step itself is skipped).
  for (let i = 0; i < 4 && !(await welcome.getByText(NOTE_EXTENSION).isVisible()); i++) {
    const next = welcome.getByRole('button', { name: /Next|Continue/ })
    if (!(await next.count())) break
    await next.first().click()
  }
  await expect(welcome.getByText(NOTE_EXTENSION)).toBeVisible()
  await expect(welcome.getByText('Get it from fuselane.app')).toHaveCount(0)
})

test('the Store copy has no start at login switch and says why', async ({ page }) => {
  await page.goto('/?empty=1&store=1')
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByTestId('login-store')).toContainText(
    "The Microsoft Store version can't start at login yet.",
  )
  await expect(page.getByRole('switch', { name: 'Start at login' })).toHaveCount(0)
  // The other settings of that group stay.
  await expect(page.getByRole('switch', { name: 'Keep the computer awake' })).toBeVisible()
  await expect(page.getByRole('radiogroup', { name: 'When everything finishes' })).toBeVisible()
})

test('the Store copy lists no helper programs, since it fetches none', async ({ page }) => {
  await page.goto('/?empty=1&store=1')
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('button', { name: 'Show it again' })).toBeVisible()
  await expect(page.getByTestId('helper-licences')).toHaveCount(0)
})

for (const [width, height] of [
  [1440, 900],
  [375, 812],
] as const) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height } })

    test('a page link has no video button in the Store copy, only the plain reason', async ({
      page,
    }) => {
      await page.goto('/?empty=1&store=1')
      const dialog = await openDialog(page)
      await dialog.getByLabel('Link').fill('https://www.youtube.com/watch?v=aqz-KE-bpKQ')
      await expect(dialog.getByTestId('videos-store')).toContainText(
        "The Microsoft Store version doesn't include videos from pages.",
      )
      await expect(
        dialog.getByRole('button', { name: 'Get the video from this page' }),
      ).toHaveCount(0)
      // Files on the page still work.
      await expect(dialog.getByRole('button', { name: 'Find files on this page' })).toBeVisible()
      await noSideways(page)
    })

    test('a video the extension hands over opens as a plain link, with no lookup', async ({
      page,
    }) => {
      await page.goto('/?empty=1&store=1')
      await expect(page.getByText('Nothing downloading yet')).toBeVisible()
      await page.evaluate(() =>
        (window as unknown as { __demoOpen: (t: string) => void }).__demoOpen(
          'fuselane-video:https://www.youtube.com/watch?v=aqz-KE-bpKQ',
        ),
      )
      const dialog = page.getByRole('dialog', { name: 'New download' })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByLabel('Link')).toHaveValue(
        'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
      )
      await expect(page.getByRole('dialog', { name: 'Get the video' })).toHaveCount(0)
      await expect(dialog.getByTestId('videos-store')).toBeVisible()
      await noSideways(page)
    })

    test('Settings reads cleanly in the Store copy', async ({ page }) => {
      await page.goto('/?empty=1&store=1')
      await page.getByRole('button', { name: 'Settings' }).click()
      await expect(page.getByTestId('updates-store')).toBeVisible()
      await expect(page.getByTestId('login-store')).toBeVisible()
      await expect(page.getByTestId('extension-store')).toBeVisible()
      await noSideways(page)
    })
  })
}
