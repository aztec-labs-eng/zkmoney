import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import path from "node:path"
import { startCaptureServer, walletDir } from "../../scripts/ui-capture/server.mjs"
import { loadChromium, localBaseUrl } from "../../scripts/ui-capture/capture-support.mjs"

// A detail modal opens with a half-second animation. While it runs, Chromium draws the card on a layer of its own,
// placed on whole pixels. When it ends, the card paints at its real offset, which is fractional whenever the card's
// height is. An icon centered against text on a fractional line height then rounds to a different pixel row from the
// text, so it drops or rises a pixel just after the modal opens (ZKM-2220). Each modal here opens with its card at
// each twelfth of a pixel, and every icon beside text must keep its place against that text when the animation ends.
const ACTIVITY = "/activity?demo=activity"
const MODALS = [
  // Sheet facts: the status tick, the address identicon and the explorer link.
  { name: "withdrawal", row: "0x9A9A9" },
  // Design-system detail rows: the transaction hash link and the request's status.
  { name: "request", row: "Owes you" },
  // The status badge in a detail row.
  { name: "incoming request", row: "You owe" },
  // The contact link under the title, and the transaction hash link.
  { name: "payment", row: "+$64.00" },
]
const OFFSETS = Array.from({ length: 12 }, (_, i) => i / 12)
const DPR = 2
// A pixel jump moves a whole CSS pixel, two device pixels here. A single device pixel is only antialiasing settling
// once the layer drops, and not a move anyone sees.
const JUMP = DPR
// The first load of a fresh checkout, which waits for Vite to bundle the dependencies.
const WARM_TIMEOUT = 240_000
// Any later load: Vite serves the wallet's two thousand modules one by one, 20 seconds' work on CI's two CPUs.
const LOAD_TIMEOUT = 60_000

let server, browser, base
const repo = path.resolve(walletDir, "../..")
before(
  async () => {
    const chromium = loadChromium(repo, process.env.PLAYWRIGHT_BROWSERS_PATH)
    const started = await startCaptureServer(Number(process.env.DETAIL_MODAL_ICONS_PORT ?? 5499))
    server = started.server
    base = localBaseUrl(started.origin)
    browser = await chromium.launch({ headless: true, args: ["--disable-dev-shm-usage"] })
    await warm()
  },
  { timeout: 300_000 },
)
after(async () => {
  try {
    await browser?.close()
  } finally {
    await server?.close()
  }
})

/** A desktop browser that reaches only the wallet's own origin. */
async function desktop() {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 832 },
    deviceScaleFactor: DPR,
    serviceWorkers: "block",
    locale: "en-US",
    timezoneId: "UTC",
  })
  await context.grantPermissions(["local-network-access"], { origin: base.origin })
  await context.route(
    (url) => url.origin !== base.origin,
    (route) => route.abort("blockedbyclient"),
  )
  return context
}

/** Loads Activity once, so that the tests' loads find Vite's dependencies bundled. */
async function warm() {
  const context = await desktop()
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(WARM_TIMEOUT)
    await page.goto(`${base.origin}${ACTIVITY}`, { waitUntil: "domcontentloaded" })
    await page.locator(".zkm-activity-row__top").first().waitFor({ state: "visible" })
  } finally {
    await context.close()
  }
}

const frame = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )

/**
 * Opens the modal behind the activity row holding `row`, its card `offset` px below where it rests and its open
 * animation paused on its last frame.
 */
async function open(page, row, offset) {
  await page.evaluate((offset) => {
    let style = document.getElementById("detail-modal-offset")
    if (!style) {
      style = document.createElement("style")
      style.id = "detail-modal-offset"
      document.head.append(style)
    }
    // The overlay centers the card, so a top margin moves it down by half the margin.
    const margin = offset * 2
    style.textContent = `dialog.ww-modal-overlay > .ww-modal { margin-top: ${margin}px !important }`
    window.__detailCard = null
    new MutationObserver((_, observer) => {
      const card = document.querySelector("dialog.ww-modal-overlay[open] > .ww-modal")
      if (!card) return
      for (const animation of card.getAnimations()) animation.pause()
      window.__detailCard = card
      observer.disconnect()
    }).observe(document.body, { subtree: true, childList: true, attributes: true })
  }, offset)
  await page.locator(".zkm-activity-row__top").filter({ hasText: row }).first().click()
  // Off the card, so that no hover style changes a row between the two looks.
  await page.mouse.move(1, 1)
  await page.waitForFunction(() => window.__detailCard)
  await page.evaluate(() => {
    for (const animation of window.__detailCard.getAnimations()) {
      animation.currentTime = animation.effect.getComputedTiming().endTime - 1
    }
  })
  await frame(page)
}

/** Every icon in the open card that sits beside text, with the columns its ink and its text's ink fall in. */
const pairs = (page) =>
  page.evaluate(() => {
    const out = []
    for (const icon of window.__detailCard.querySelectorAll("svg, img")) {
      const box = icon.getBoundingClientRect()
      const decorative = icon.closest("button[aria-label], .zkm-spinner")
      if (box.height < 10 || box.height > 20 || decorative) continue
      const host = icon.parentElement
      const text = [...host.childNodes]
        .filter(
          (node) =>
            node !== icon &&
            (node.nodeType === Node.TEXT_NODE ||
              (node.nodeType === Node.ELEMENT_NODE &&
                !node.matches("svg, img") &&
                !node.querySelector("svg, img"))),
        )
        .map((node) => node.textContent)
        .join("")
        .trim()
      if (!text) continue
      const hostBox = host.getBoundingClientRect()
      const textOnRight = hostBox.right - box.right > box.left - hostBox.left
      out.push({
        label: `${host.className?.baseVal ?? host.className ?? host.tagName} (${text})`,
        clip: {
          x: Math.floor(Math.min(hostBox.x, box.x)) - 2,
          y: Math.floor(Math.min(hostBox.y, box.y)) - 3,
          width: Math.ceil(Math.max(hostBox.width, box.width)) + 4,
          height: Math.ceil(Math.max(hostBox.height, box.height)) + 6,
        },
        icon: [box.left, box.right],
        text: textOnRight ? [box.right + 3, hostBox.right] : [hostBox.left, box.left - 3],
      })
    }
    return out
  })

/** For each pair, the device-pixel rows between the top of the icon's ink and the top of its text's ink. */
async function gaps(page, found) {
  const out = []
  for (const pair of found) {
    const png = (await page.screenshot({ clip: pair.clip })).toString("base64")
    const column = (x) => Math.round((x - pair.clip.x) * DPR)
    out.push(
      await page.evaluate(
        async ({ png, columns }) => {
          const bitmap = await createImageBitmap(
            await (await fetch(`data:image/png;base64,${png}`)).blob(),
          )
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
          const context = canvas.getContext("2d")
          context.drawImage(bitmap, 0, 0)
          const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height)
          const distance = (i) =>
            Math.abs(data[i] - data[0]) +
            Math.abs(data[i + 1] - data[1]) +
            Math.abs(data[i + 2] - data[2])
          // The first row inked at least half as strongly as the columns' strongest pixel, which
          // finds muted text and a thin glyph such as "--" alike.
          const top = ([from, to]) => {
            const pixels = []
            for (let y = 0; y < height; y++) {
              for (let x = Math.max(0, from); x < Math.min(width, to); x++) {
                pixels.push([y, distance((y * width + x) * 4)])
              }
            }
            const strongest = Math.max(...pixels.map(([, ink]) => ink))
            return pixels.find(([, ink]) => ink >= strongest / 2)[0]
          }
          return top(columns[0]) - top(columns[1])
        },
        { png, columns: [pair.icon.map(column), pair.text.map(column)] },
      ),
    )
  }
  return out
}

for (const modal of MODALS) {
  test(
    `the ${modal.name} modal's icons keep their place against their text when it finishes opening`,
    { timeout: 240_000 },
    async () => {
      const context = await desktop()
      try {
        const page = await context.newPage()
        page.setDefaultTimeout(20_000)
        await page.goto(`${base.origin}${ACTIVITY}`, {
          waitUntil: "domcontentloaded",
          timeout: LOAD_TIMEOUT,
        })
        await page
          .locator(".zkm-activity-row__top")
          .first()
          .waitFor({ state: "visible", timeout: LOAD_TIMEOUT })
        const moved = []
        for (const offset of OFFSETS) {
          await open(page, modal.row, offset)
          const found = await pairs(page)
          assert.ok(found.length > 0, `the ${modal.name} modal has icons beside text`)
          const opening = await gaps(page, found)
          await page.evaluate(() => {
            for (const animation of window.__detailCard.getAnimations()) animation.finish()
          })
          await frame(page)
          const opened = await gaps(page, found)
          found.forEach((pair, i) => {
            const move = opened[i] - opening[i]
            if (Math.abs(move) >= JUMP) {
              moved.push(`card +${offset.toFixed(3)}px: ${pair.label} moved ${move} device px`)
            }
          })
          await page.keyboard.press("Escape")
          await page.locator("dialog.ww-modal-overlay[open]").waitFor({ state: "detached" })
        }
        assert.deepEqual(moved, [], "no icon moves against its text when the open animation ends")
      } finally {
        await context.close()
      }
    },
  )
}
