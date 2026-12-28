#!/usr/bin/env node
/**
 * Rasterize each extension icon directly from size-specific vector geometry.
 * Do not scale one bitmap to other sizes: 16px/32px use simplified, pixel-aligned
 * geometry so straight edges stay crisp and small details remain legible.
 *
 * Usage: npm run icons
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const iconsDir = path.join(root, 'icons')

const ICONS = [
  {
    size: 16,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16">
  <rect x="0" y="0" width="16" height="16" rx="3.5" fill="#0f766e"/>
  <path d="M2 4 L4 6 L8 2" fill="none" stroke="#fde68a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="10" y="3" width="4" height="2" rx="1" fill="#f8fafc"/>
  <circle cx="4.5" cy="9" r="1.5" fill="#99f6e4"/>
  <rect x="7" y="8" width="6" height="2" rx="1" fill="#f8fafc"/>
  <circle cx="4.5" cy="13" r="1.5" fill="#99f6e4"/>
  <rect x="7" y="12" width="4" height="2" rx="1" fill="#f8fafc"/>
</svg>`,
  },
  {
    size: 32,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">
  <rect x="0.5" y="0.5" width="31" height="31" rx="6.5" fill="#0f766e" stroke="#115e59" stroke-width="1"/>
  <path d="M7 10 L9.75 12.75 L14.5 7.5" fill="none" stroke="#fde68a" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="18" y="8" width="7" height="3" rx="1.5" fill="#f8fafc"/>
  <circle cx="10" cy="16.5" r="1.5" fill="#99f6e4"/>
  <rect x="14" y="15" width="12" height="3" rx="1.5" fill="#f8fafc"/>
  <circle cx="10" cy="23.5" r="1.5" fill="#99f6e4"/>
  <rect x="14" y="22" width="9" height="3" rx="1.5" fill="#f8fafc"/>
</svg>`,
  },
  {
    size: 48,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48">
  <rect x="1" y="1" width="46" height="46" rx="10" fill="#0f766e" stroke="#115e59" stroke-width="2"/>
  <path d="M10.5 15 L14.5 19 L22 11.5" fill="none" stroke="#fde68a" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="27" y="13" width="11" height="4" rx="2" fill="#f8fafc"/>
  <circle cx="15" cy="25" r="2.25" fill="#99f6e4"/>
  <rect x="21" y="23" width="17" height="4" rx="2" fill="#f8fafc"/>
  <circle cx="15" cy="35" r="2.25" fill="#99f6e4"/>
  <rect x="21" y="33" width="13" height="4" rx="2" fill="#f8fafc"/>
</svg>`,
  },
  {
    size: 128,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <rect x="2" y="2" width="124" height="124" rx="26" fill="#0f766e" stroke="#115e59" stroke-width="4"/>
  <path d="M28 40 L39 51 L58 30" fill="none" stroke="#fde68a" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="72" y="34" width="30" height="10" rx="5" fill="#f8fafc"/>
  <circle cx="40" cy="66" r="6" fill="#99f6e4"/>
  <rect x="56" y="61" width="46" height="10" rx="5" fill="#f8fafc"/>
  <circle cx="40" cy="92" r="6" fill="#99f6e4"/>
  <rect x="56" y="87" width="34" height="10" rx="5" fill="#f8fafc"/>
</svg>`,
  },
  {
    size: 128,
    path: 'icon.svg',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <rect x="2" y="2" width="124" height="124" rx="26" fill="#0f766e" stroke="#115e59" stroke-width="4"/>
  <path d="M28 40 L39 51 L58 30" fill="none" stroke="#fde68a" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="72" y="34" width="30" height="10" rx="5" fill="#f8fafc"/>
  <circle cx="40" cy="66" r="6" fill="#99f6e4"/>
  <rect x="56" y="61" width="46" height="10" rx="5" fill="#f8fafc"/>
  <circle cx="40" cy="92" r="6" fill="#99f6e4"/>
  <rect x="56" y="87" width="34" height="10" rx="5" fill="#f8fafc"/>
</svg>`,
  },
]

const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 128, height: 128 }, deviceScaleFactor: 1 })
  fs.mkdirSync(iconsDir, { recursive: true })
  for (const icon of ICONS) {
    const target = path.join(iconsDir, icon.path || `icon${icon.size}.png`)
    if (icon.path) {
      fs.writeFileSync(target, `${icon.svg}\n`, 'utf8')
      continue
    }
    await page.setViewportSize({ width: icon.size, height: icon.size })
    await page.setContent(
      `<!doctype html><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}svg{display:block;width:${icon.size}px;height:${icon.size}px}</style>${icon.svg}`,
    )
    const png = await page.screenshot({ type: 'png', omitBackground: true })
    const width = png.readUInt32BE(16)
    const height = png.readUInt32BE(20)
    if (width !== icon.size || height !== icon.size) {
      throw new Error(`icon${icon.size}.png rendered at ${width}x${height}`)
    }
    fs.writeFileSync(target, png)
    console.log(`Wrote icons/icon${icon.size}.png (${width}x${height}, ${png.length} bytes)`)
  }
} finally {
  await browser.close()
}
