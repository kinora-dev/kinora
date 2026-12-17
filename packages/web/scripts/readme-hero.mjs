// Frame the website's overview screenshot into the README hero, light + dark, on a flat background.
// Run website-screenshots.mjs first (VIEWS=overview is enough), then:
//
//   node packages/web/scripts/readme-hero.mjs
import { readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'

const SHOTS = new URL('../../../website/src/assets/screenshots/', import.meta.url).pathname
const OUT = new URL('../../../.github/assets/', import.meta.url).pathname
const W = 1200
const MARGIN = 56
const CARD = W - MARGIN * 2
// The overview's content ends above the 900px fold: keep its top 770 CSS px (of 1440).
const CROP = 770
const CARD_H = Math.round(CARD * CROP / 1440)
const H = CARD_H + MARGIN * 2

const THEMES = {
  light: { bg: '#f4f4f5', border: '#d4d4d8' },
  dark: { bg: '#1c1c1f', border: '#323238' },
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 2 })
for (const [theme, c] of Object.entries(THEMES)) {
  const img = `data:image/png;base64,${readFileSync(`${SHOTS}overview-${theme}.png`).toString('base64')}`
  await page.setContent(`<!doctype html><html><head><style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{width:${W}px;height:${H}px;background:${c.bg};overflow:hidden;position:relative}
    .card{position:absolute;top:${MARGIN}px;left:${MARGIN}px;width:${CARD}px;height:${CARD_H}px;overflow:hidden;border-radius:12px;border:1px solid ${c.border}}
    .card img{display:block;width:100%}
  </style></head><body><div class="card"><img src="${img}"></div></body></html>`)
  await page.locator('img').evaluate(el => el.decode())
  await page.screenshot({ path: `${OUT}readme-hero-${theme}.png` })
  console.log(`wrote readme-hero-${theme}.png`)
}
await browser.close()
