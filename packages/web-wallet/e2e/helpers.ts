import { expect, type BrowserContext, type Page } from "@playwright/test"

/**
 * PRF-capable virtual authenticator over CDP (roadmap U8: Chromium's
 * `hasPrf` works headless) — passkeys with real key derivation, no prompts.
 */
export async function addVirtualAuthenticator(context: BrowserContext, page: Page): Promise<void> {
  const cdp = await context.newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      automaticPresenceSimulation: true,
    } as never,
  })
}

/**
 * Wipe this origin's browser data the way a user clearing site data would — every storage backend,
 * not just `localStorage`.
 *
 * The PXE keeps its store in an OPFS-backed sqlite file, and it holds sync access handles for as
 * long as the app is mounted. Clearing `localStorage` out from under a LIVE PXE leaves a torn
 * pair — records gone, database still open and half-written — and the next boot fails with
 * `SQLITE_CORRUPT: database disk image is malformed`, which no amount of Retry recovers because
 * every attempt reopens the same corrupt file. So navigate away first (unmounting the app releases
 * the handles), then clear the origin over CDP, which reaches OPFS and IndexedDB as well.
 */
export async function wipeBrowserData(context: BrowserContext, page: Page): Promise<void> {
  const origin = new URL(page.url()).origin
  await page.goto("about:blank")
  const cdp = await context.newCDPSession(page)
  await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" })
}

/**
 * Drive the full onboarding flow and land on the wallet home. Each stage transition is an on-chain
 * assertion, but of different things: the passkey step is reached after a live Registry
 * claim-status read, while the email step is reached on CUSTODY — the account-service accepted the
 * signed signup op — which is not inclusion. Inclusion is proven separately below, by waiting for
 * the background detection tick to settle the identity.
 *
 * The sponsored ClaimFPC setup tx is NOT sent here: the first transaction-submitting flow batches
 * the subscribe into its own tx (`pendingSubscribeContext`). Returns the account's L2 address from
 * the persisted identity.
 */
export async function onboard(
  page: Page,
  handle: string,
  flowTimeout: number,
  opts?: { consent?: "grant" | "decline" },
): Promise<string> {
  await page.goto(`/claim/${handle}`)
  await expect(page.getByRole("heading", { name: "You're in!" })).toBeVisible({ timeout: 15_000 })
  // The claim-link handle prefills the input; the test-mode X session adopts it and the claim
  // status is a real Registry read.
  await page.getByRole("button", { name: /Unlock access/ }).click()
  await expect(page.getByText(`Welcome @${handle}`)).toBeVisible({ timeout: 30_000 })
  // Real passkey ceremony (waits on PXE boot when it is still coming up), then the
  // claim chains automatically — custody saves the identity and shows "All set!".
  await page.getByRole("button", { name: "Create account" }).click()
  await expect(page.getByTestId("all-set")).toBeVisible({ timeout: 600_000 })
  // Onboarding carousel: two Next slides, then "Let's go!" opens the analytics consent
  // prompt — the last gate before Home. Decline by default so other specs send nothing.
  await page.getByRole("button", { name: /^Next/ }).click()
  await page.getByRole("button", { name: /^Next/ }).click()
  await page.getByRole("button", { name: /Let's go!/ }).click()
  await expect(page.getByRole("heading", { name: "Help improve zk.money" })).toBeVisible()
  await page
    .getByRole("button", {
      name: (opts?.consent ?? "decline") === "grant" ? "Share anonymous data" : "No thanks",
    })
    .click()
  await expect(page.getByText("Balance", { exact: true })).toBeVisible({ timeout: flowTimeout })
  const address = await page.evaluate(
    () => JSON.parse(localStorage.getItem("webwallet.identity")!).address as string,
  )
  expect(address).toMatch(/^0x/)
  expect(await hasSettledIdentity(page)).toBe(true)
  expect(await hasCachedNameClaim(page, address)).toBe(true)
  return address
}

/**
 * Whether the stored identity has lost its `pending` flag within `timeoutMs`. Onboarding saves the
 * identity on custody; a detection tick drops the flag once the Registry resolves the name to the
 * account, so this — not the email step — is where the e2e proves L1 inclusion. A retracted
 * identity (the name race was lost) reads as unsettled.
 */
export async function hasSettledIdentity(page: Page, timeoutMs = 60_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const settled = await page.evaluate(() => {
      const raw = localStorage.getItem("webwallet.identity")
      return raw ? (JSON.parse(raw) as { pending?: boolean }).pending !== true : false
    })
    if (settled || Date.now() >= deadline) return settled
    await page.waitForTimeout(1_000)
  }
}

/**
 * Whether the device cached this account's NameClaim artifacts, waiting up to `timeoutMs` for the
 * entry: the detection tick writes it from the Registry's `NameClaimed` log when the claim
 * confirms, which can land a few polls after onboarding hands over to home.
 *
 * A CACHE, not a pending-work flag: `NameClaimStore` persists through `WebStorageAdapter`, and the
 * same artifacts are recoverable from that log if it is ever missing.
 */
export async function hasCachedNameClaim(
  page: Page,
  address: string,
  timeoutMs = 60_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const cached = await page.evaluate((addr) => {
      // WebStorageAdapter scopes account keys as `obsidion.<storageId>.<key>`; an entered
      // account always has an id, so never fall back to the unscoped key.
      const id = localStorage.getItem("webwallet.storageId")
      const raw = id && localStorage.getItem(`obsidion.${id}.obsidion_name_claims`)
      if (!raw) return false
      return (JSON.parse(raw) as Record<string, unknown>)[addr.toLowerCase()] !== undefined
    }, address)
    if (cached || Date.now() >= deadline) return cached
    await page.waitForTimeout(1_000)
  }
}

// Benign console.errors during a heavy boot — not app failures. The ContractService
// getInstance line is an expected first-call path; "externalized for browser" is a
// vite polyfill notice; a bare resource 404 (no stack, asset/network noise) is not a
// JS error. Real JS errors and uncaught exceptions (pageerror) still fail the test.
const BENIGN_CONSOLE_ERROR =
  /getInstance requires at least storage|externalized for browser|Failed to load resource/i

/** Collects genuine page console errors + uncaught exceptions for end-of-test assertion. */
export function collectPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on("console", (msg) => {
    const text = msg.text()
    if (msg.type() === "error" && !BENIGN_CONSOLE_ERROR.test(text)) errors.push(text.slice(0, 300))
  })
  page.on("pageerror", (err) => errors.push(String(err).slice(0, 300)))
  return errors
}

/**
 * Pipes browser console warnings/errors + uncaught exceptions to the test's
 * stdout, so a long flow that stalls (e.g. a failed background TEE connect)
 * is diagnosable from the CI log without a trace artifact.
 */
export function forwardBrowserProblems(page: Page): void {
  page.on("console", (msg) => {
    const type = msg.type()
    if (type !== "error" && type !== "warning") return
    const text = msg.text()
    if (BENIGN_CONSOLE_ERROR.test(text)) return
    console.log(`[browser:${type}] ${text.slice(0, 500)}`)
  })
  page.on("pageerror", (err) => console.log(`[browser:pageerror] ${String(err).slice(0, 500)}`))
}
