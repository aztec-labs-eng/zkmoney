import {
  expect,
  type BrowserContext,
  type CDPSession,
  type Locator,
  type Page,
} from "@playwright/test"

/**
 * Per-test budget. Nothing is expected to use this — it is the ceiling that turns a hang into a
 * report while the run is still worth reading. CI's worst spec is a few minutes; a local run with
 * in-browser proving on is several times that, hence the headroom.
 */
export const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 600_000)

/** The whole page as one whitespace-collapsed string — for text no locator can name. */
export const bodyText = async (page: Page) =>
  (await page.locator("body").innerText()).replace(/\s+/g, " ")

/**
 * A laptop holds every passkey ceremony at the phone steps until the user presses on; the suite's
 * default posture is a laptop, so every ceremony trigger is followed by this.
 */
export async function continuePastPhoneSteps(page: Page, timeout = 60_000): Promise<void> {
  await page.getByTestId("phone-steps-continue").click({ timeout })
}

/**
 * Where a sign-in on a browser with no record of the passkey lands. Nothing local names the
 * passkey's public key, so the sign-in holds at the "approve again" sheet and a second assertion
 * recovers the key before the account is derived; landing without that sheet means the key came
 * from somewhere this browser should not have.
 */
export async function afterApprovingAgain(
  page: Page,
  landed: Locator,
  timeout: number,
): Promise<void> {
  const again = page.getByTestId("approve-again")
  await expect(landed.or(again).first()).toBeVisible({ timeout })
  expect(await again.isVisible(), "the sign-in settled the passkey key with no second prompt").toBe(
    true,
  )
  await page.getByTestId("approve-again-continue").click()
  await expect(landed).toBeVisible({ timeout })
}

/**
 * After a reload the cached master key normally reopens the wallet with no prompt; a session
 * without a cache (a wiped one, a mismatch) lands on the unlock screen instead. Wait for either the
 * unlock button or `settled`, and unlock through the phone steps only when asked.
 */
export async function unlockIfLocked(
  page: Page,
  settled: Locator,
  timeout = 120_000,
): Promise<void> {
  const unlock = page.getByRole("button", { name: "Unlock with passkey" })
  await expect(unlock.or(settled).first()).toBeVisible({ timeout })
  if (await unlock.isVisible()) {
    await unlock.click()
    await continuePastPhoneSteps(page)
  }
}

/** Which side of the passkey policy a virtual authenticator plays. */
export type AuthenticatorPosture = "laptop" | "phone"

/** The CDP handle on a virtual authenticator, for reading what it has signed. */
export type VirtualAuthenticator = { cdp: CDPSession; authenticatorId: string }

/**
 * PRF-capable virtual authenticator over CDP (Chromium's `hasPrf` works headless) — passkeys with
 * real key derivation, no prompts. A laptop asks another device for its passkey, so the suite's
 * default is a roaming (`usb`) authenticator, which Chromium reports as `cross-platform` and the
 * policy therefore takes for a security key; a phone keeps its own, so `internal`. The backup flags
 * follow from that: a roaming key holds the only copy, a phone's passkey syncs.
 */
export async function addVirtualAuthenticator(
  context: BrowserContext,
  page: Page,
  posture: AuthenticatorPosture = "laptop",
): Promise<VirtualAuthenticator> {
  const cdp = await context.newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: posture === "laptop" ? "usb" : "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      defaultBackupEligibility: posture === "phone",
      defaultBackupState: posture === "phone",
      automaticPresenceSimulation: true,
    },
  })
  return { cdp, authenticatorId }
}

/** How many assertions the authenticator has signed so far: its credentials' sign counts, summed. */
export async function assertionCount({
  cdp,
  authenticatorId,
}: VirtualAuthenticator): Promise<number> {
  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId })
  return credentials.reduce((total, credential) => total + credential.signCount, 0)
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
 * Pipes browser console warnings/errors + uncaught exceptions to the test's stdout, so a long flow
 * that stalls (e.g. a failed background TEE connect) is diagnosable from the CI log without a trace
 * artifact. `label` distinguishes the pages of a two-wallet spec.
 */
export function forwardBrowserProblems(page: Page, label = "browser"): void {
  page.on("console", (msg) => {
    const type = msg.type()
    if (type !== "error" && type !== "warning") return
    const text = msg.text()
    if (BENIGN_CONSOLE_ERROR.test(text)) return
    console.log(`[${label}:${type}] ${text.slice(0, 500)}`)
  })
  page.on("pageerror", (err) => console.log(`[${label}:pageerror] ${String(err).slice(0, 500)}`))
}

/** Wait for `successText`, failing FAST with the modal report if an error surfaces instead. */
export async function raceErrorModal(page: Page, successText: string, timeout = 300_000) {
  await Promise.race([
    page.getByText(successText).waitFor({ timeout }),
    page
      .getByRole("alertdialog")
      .waitFor({ timeout })
      .then(async () => {
        throw new Error(
          `flow surfaced an error instead of "${successText}": ${(await bodyText(page)).slice(
            0,
            400,
          )}`,
        )
      }),
  ])
}

/**
 * A value read out of `localStorage` under the account-scoped namespace `WebStorageAdapter` uses
 * (`obsidion.<storageId>.<key>`). Returns null before an account exists — the unscoped key is never
 * the right answer for an entered account.
 */
export function readAccountStorage<T>(page: Page, key: string): Promise<T | null> {
  return page
    .evaluate((k) => {
      const id = localStorage.getItem("webwallet.storageId")
      const raw = id && localStorage.getItem(`obsidion.${id}.${k}`)
      return raw ? (JSON.parse(raw) as unknown) : null
    }, key)
    .catch(() => null) as Promise<T | null> // a navigation mid-read is not a failure
}
