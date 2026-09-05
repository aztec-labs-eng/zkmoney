import { expect, test } from "@playwright/test"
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
  candidates: { first: `0x${"11".repeat(32)}` },
}

/** The campaign's completion page, reduced to the frame and the post. */
const campaignPage = `<!DOCTYPE html><html><body>
<iframe id="bridge" src="${WALLET_ORIGIN}/bridge.html" hidden></iframe>
<script>
  window.acks = []
  window.addEventListener("message", (e) => {
    if (e.origin === ${JSON.stringify(WALLET_ORIGIN)}) window.acks.push(e.data)
  })
  window.post = (m) => document.getElementById("bridge").contentWindow.postMessage(m, ${JSON.stringify(
    WALLET_ORIGIN,
  )})
</script></body></html>`

// The frame's header says who may frame it, and material written inside the frame is what a
// top-level page on the wallet origin reads: same site, one storage.
test("material posted into the frame is read by a top-level wallet page", async ({
  page,
  context,
}) => {
  const headers = await page.request.head(`${WALLET_ORIGIN}/bridge.html`)
  expect(headers.headers()["content-security-policy"]).toBe(`frame-ancestors ${CAMPAIGN_ORIGIN}`)

  await page.route(`${CAMPAIGN_ORIGIN}/**`, (route) =>
    route.fulfill({ body: campaignPage, contentType: "text/html" }),
  )
  await page.goto(`${CAMPAIGN_ORIGIN}/completion`)
  await page.frameLocator("#bridge").locator("body").waitFor({ state: "attached" })
  await page.evaluate((m) => (window as unknown as { post: (m: unknown) => void }).post(m), message)
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { acks: unknown[] }).acks))
    .toEqual([{ v: 1, type: "handoff-ack", nonce: "e2e-1" }])

  const wallet = await context.newPage()
  await wallet.goto(`${WALLET_ORIGIN}/bridge.html`)
  const stored = await wallet.evaluate(() => localStorage.getItem("webwallet.handoff"))
  expect(JSON.parse(stored!)).toEqual({
    v: 1,
    derivedAt: message.derivedAt,
    rpId: "localhost",
    credentialId: CRED,
    pubkeyHex: `0x${"ab".repeat(64)}`,
    candidates: message.candidates,
  })
  expect(await wallet.evaluate(() => localStorage.getItem("webwallet.storageId"))).toBeNull()
})

test("a post from another origin, or a malformed one, writes nothing and gets no ack", async ({
  page,
  context,
}) => {
  const other = `http://127.0.0.1:${WALLET_PORT + 3}`
  await page.route(`${other}/**`, (route) =>
    route.fulfill({ body: campaignPage, contentType: "text/html" }),
  )
  await page.goto(`${other}/completion`)
  await page.frameLocator("#bridge").locator("body").waitFor({ state: "attached" })
  await page.evaluate((m) => (window as unknown as { post: (m: unknown) => void }).post(m), message)
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => (window as unknown as { acks: unknown[] }).acks)).toEqual([])

  await page.route(`${CAMPAIGN_ORIGIN}/**`, (route) =>
    route.fulfill({ body: campaignPage, contentType: "text/html" }),
  )
  await page.goto(`${CAMPAIGN_ORIGIN}/completion`)
  await page.frameLocator("#bridge").locator("body").waitFor({ state: "attached" })
  await page.evaluate((m) => (window as unknown as { post: (m: unknown) => void }).post(m), {
    ...message,
    candidates: { first: `0x${"ff".repeat(32)}` },
  })
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => (window as unknown as { acks: unknown[] }).acks)).toEqual([])

  const wallet = await context.newPage()
  await wallet.goto(`${WALLET_ORIGIN}/bridge.html`)
  expect(await wallet.evaluate(() => localStorage.getItem("webwallet.handoff"))).toBeNull()
})
