import { expect, test, type Page } from "@playwright/test"
import { CAMPAIGN_ORIGIN, WALLET_PORT } from "../../playwright.bridge.config"

const WALLET_ORIGIN = `http://localhost:${WALLET_PORT}`
const CRED = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCde"
const message = {
  v: 1,
  type: "handoff-material",
  nonce: "e2e-1",
  derivedAt: 1757000000000,
  rpId: "localhost",
  credentialId: CRED,
  pubkeyHex: "ab".repeat(64),
  candidates: { first: `0x${"11".repeat(32)}`, second: `0x${"22".repeat(32)}` },
}

type CampaignWindow = Window & {
  acks: unknown[]
  bridgeLoaded: boolean
  post: (m: unknown) => void
  handoff: (m: unknown) => void
}

/** The campaign's completion page, reduced to the frame and the click handler: post, then open. */
const campaignPage = `<!DOCTYPE html><html><body>
<iframe id="bridge" src="${WALLET_ORIGIN}/bridge.html" hidden onload="window.bridgeLoaded = true"></iframe>
<button id="handoff">Get instant access</button>
<script>
  window.acks = []
  window.addEventListener("message", (e) => {
    if (e.origin === ${JSON.stringify(WALLET_ORIGIN)}) window.acks.push(e.data)
  })
  window.post = (m) => document.getElementById("bridge").contentWindow.postMessage(m, ${JSON.stringify(
    WALLET_ORIGIN,
  )})
  window.handoff = (m) => { window.post(m); window.open(${JSON.stringify(
    WALLET_ORIGIN,
  )} + "/bridge.html", "_blank") }
  document.getElementById("handoff").addEventListener("click", () => window.handoff(${JSON.stringify(
    message,
  )}))
</script></body></html>`

const fulfilCampaign = (page: Page, origin: string) =>
  page.route(`${origin}/**`, (route) =>
    route.fulfill({ body: campaignPage, contentType: "text/html" }),
  )

/** The campaign posts only once the frame has loaded; the tests wait the same way. */
const frameLoaded = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => (window as unknown as CampaignWindow).bridgeLoaded))
    .toBe(true)

const acks = (page: Page) => page.evaluate(() => (window as unknown as CampaignWindow).acks)

// The frame's header says who may frame it, and material written inside the frame is what a
// top-level page on the wallet origin reads (Chromium keys the frame's storage on the site; WebKit
// keys it on the origin, so there the wallet finds nothing and falls back to the ceremony).
test("material posted into the frame is read by the wallet tab the same click opens", async ({
  page,
  context,
  browserName,
}) => {
  const headers = await page.request.head(`${WALLET_ORIGIN}/bridge.html`)
  expect(headers.headers()["content-security-policy"]).toBe(`frame-ancestors ${CAMPAIGN_ORIGIN}`)

  await fulfilCampaign(page, CAMPAIGN_ORIGIN)
  await page.goto(`${CAMPAIGN_ORIGIN}/completion`)
  await frameLoaded(page)

  // A real click posts and opens in one task, as the campaign's handler does. The wallet tab's
  // read starts before anyone looks for the ack, the way the wallet's own reader does.
  const opened = context.waitForEvent("page")
  await page.click("#handoff")
  const wallet = await opened
  const stored = () => wallet.evaluate(() => localStorage.getItem("webwallet.handoff"))
  if (browserName === "webkit") {
    await expect.poll(() => acks(page)).toEqual([{ v: 1, type: "handoff-ack", nonce: "e2e-1" }])
    await page.waitForTimeout(500)
    expect(await stored()).toBeNull()
    return
  }
  await expect.poll(stored).not.toBeNull()
  await expect.poll(() => acks(page)).toEqual([{ v: 1, type: "handoff-ack", nonce: "e2e-1" }])
  expect(JSON.parse((await stored())!)).toEqual({
    v: 1,
    derivedAt: message.derivedAt,
    rpId: "localhost",
    credentialId: CRED,
    pubkeyHex: `0x${"ab".repeat(64)}`,
    candidates: message.candidates,
  })
  // The bridge writes the hand-off material and nothing else: no session pointer, in no partition.
  expect(await wallet.evaluate(() => Object.keys(localStorage))).toEqual(["webwallet.handoff"])
})

test("a post from another origin, or a malformed one, writes nothing and gets no ack", async ({
  page,
  context,
}) => {
  // Serve the bridge without its framing header so the foreign page can render it: the listener's
  // own origin check, not the browser's frame refusal, is what this half exercises.
  const other = `http://127.0.0.1:${WALLET_PORT + 3}`
  await page.route(`${WALLET_ORIGIN}/bridge.html`, async (route) => {
    const response = await route.fetch()
    const headers = { ...response.headers() }
    delete headers["content-security-policy"]
    await route.fulfill({ response, headers })
  })
  await fulfilCampaign(page, other)
  await page.goto(`${other}/completion`)
  await frameLoaded(page)
  await page.evaluate((m) => (window as unknown as CampaignWindow).post(m), message)
  await page.waitForTimeout(500)
  expect(await acks(page)).toEqual([])
  await page.unroute(`${WALLET_ORIGIN}/bridge.html`)

  await fulfilCampaign(page, CAMPAIGN_ORIGIN)
  await page.goto(`${CAMPAIGN_ORIGIN}/completion`)
  await frameLoaded(page)
  await page.evaluate((m) => (window as unknown as CampaignWindow).post(m), {
    ...message,
    candidates: { first: `0x${"ff".repeat(32)}` },
  })
  const wallet = await context.newPage()
  await wallet.goto(`${WALLET_ORIGIN}/bridge.html`)
  expect(await wallet.evaluate(() => localStorage.getItem("webwallet.handoff"))).toBeNull()

  // A valid control message after the bad one: its ack proves the frame was listening all along,
  // and it is the only ack there is.
  await page.evaluate((m) => (window as unknown as CampaignWindow).post(m), {
    ...message,
    nonce: "e2e-control",
  })
  await expect.poll(() => acks(page)).toEqual([{ v: 1, type: "handoff-ack", nonce: "e2e-control" }])
})
