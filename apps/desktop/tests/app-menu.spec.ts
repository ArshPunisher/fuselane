import { expect, test } from '@playwright/test'

// The AppImage's offer to join the apps menu (?appmenu=1 in the demo backend;
// app_menu.rs in the app).

const OFFER = 'Add Fuselane to your apps menu'

test('no offer unless the app says so', async ({ page }) => {
  await page.goto('/?empty=1')
  await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible()
  await expect(page.getByText(OFFER)).toHaveCount(0)
})

test('adding it says where it is now, and that the download can go', async ({ page }) => {
  await page.goto('/?empty=1&appmenu=1')
  await page.getByRole('button', { name: 'Add to apps' }).click()
  await expect(page.getByRole('button', { name: 'Adding…' })).toBeDisabled()
  await expect(page.getByText('Fuselane is in your apps menu.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add to apps' })).toHaveCount(0)
})

test('a failure says why and leaves the offer for another try', async ({ page }) => {
  await page.goto('/?empty=1&appmenu=fail')
  await page.getByRole('button', { name: 'Add to apps' }).click()
  await expect(page.locator('.toast')).toContainText("can't find the AppImage")
  await expect(page.locator('.toast')).toContainText('open it again')
  await expect(page.getByRole('button', { name: 'Add to apps' })).toBeEnabled()
})

test('turning it down closes it', async ({ page }) => {
  await page.goto('/?empty=1&appmenu=1')
  const banner = page.locator('.update-banner').filter({ hasText: OFFER })
  await banner.getByRole('button', { name: 'Dismiss' }).click()
  await expect(page.getByText(OFFER)).toHaveCount(0)
})

test('it fits the smallest window', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 560 })
  await page.goto('/?empty=1&appmenu=1')
  await expect(page.getByRole('button', { name: 'Add to apps' })).toBeInViewport()
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
  expect(wide).toBe(false)
})
