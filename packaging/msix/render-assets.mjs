// Renders the Microsoft Store package's icons (packaging/msix/Assets) from the brand
// icon (../brand/app-icon.svg), so there is one source of truth.
// Usage: node packaging/msix/render-assets.mjs   (from anywhere; writes next to this file)
//
// The brand icon sits on the macOS icon grid (the tile has 100 px of margin in a
// 1024 px square). Windows draws its own plate behind a tile logo and wants the
// picture to fill it, so the tile is cropped to its edge before it is scaled.
import { chromium } from '../../apps/desktop/node_modules/@playwright/test/index.mjs'
import { mkdirSync, readFileSync } from 'node:fs'

const out = new URL('Assets/', import.meta.url).pathname
mkdirSync(out, { recursive: true })
const source = readFileSync(new URL('../brand/app-icon.svg', import.meta.url), 'utf8')
const tile = source.replace('viewBox="0 0 1024 1024"', 'viewBox="100 100 824 824"')
if (tile === source) throw new Error('app-icon.svg changed: update the crop in render-assets.mjs')

const browser = await chromium.launch()

/** A square logo, `size` px, filling the file. */
async function square(file, size) {
  const page = await browser.newPage({ viewport: { width: size, height: size } })
  await page.setContent(
    `<html><body style="margin:0">${tile.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`,
  )
  await page.screenshot({ path: `${out}${file}`, omitBackground: true })
  await page.close()
}

/** The wide tile: the logo centred on the brand's graphite, at the plate's own height. */
async function wide(file, width, height) {
  const mark = Math.round(height * 0.72)
  const page = await browser.newPage({ viewport: { width, height } })
  await page.setContent(
    `<html><body style="margin:0;width:${width}px;height:${height}px;display:grid;place-items:center;background:linear-gradient(#1a1e25,#0a0c11)">${tile.replace('<svg ', `<svg width="${mark}" height="${mark}" `)}</body></html>`,
  )
  await page.screenshot({ path: `${out}${file}` })
  await page.close()
}

// Tile logos by scale (100% = 44, 150, 71, 50 px), the Store listing logo, and the
// taskbar, title bar and file icons by target size (plated and unplated).
for (const [name, base] of [
  ['Square44x44Logo', 44],
  ['Square150x150Logo', 150],
  ['Square71x71Logo', 71],
  ['StoreLogo', 50],
]) {
  const scales = name === 'Square44x44Logo' || name === 'StoreLogo' ? [100, 200, 400] : [100, 200]
  for (const s of scales) await square(`${name}.scale-${s}.png`, Math.round((base * s) / 100))
}
for (const size of [16, 24, 32, 48, 256]) {
  await square(`Square44x44Logo.targetsize-${size}.png`, size)
  await square(`Square44x44Logo.targetsize-${size}_altform-unplated.png`, size)
}
for (const s of [100, 200])
  await wide(`Wide310x150Logo.scale-${s}.png`, 310 * (s / 100), 150 * (s / 100))

await browser.close()
