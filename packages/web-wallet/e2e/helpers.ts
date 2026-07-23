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
 * Drive the full onboarding flow (see onboarding.spec.ts for the per-stage
 * commentary) and land on the wallet home. Returns the account's L2 address
 * from the persisted identity.
 */
export async function onboard(page: Page, handle: string, flowTimeout: number): Promise<string> {
  await page.goto(`/claim/${handle}`)
  await expect(page.getByText("is yours to claim")).toBeVisible({ timeout: 15_000 })
  await page.getByRole("button", { name: /Sign up with/ }).click()
  await expect(page.getByText(`Secure @${handle}`)).toBeVisible({ timeout: 30_000 })
  await page.getByRole("button", { name: "Create passkey" }).click()
  await expect(page.getByText("Stay in the loop")).toBeVisible({ timeout: 600_000 })
  await page.getByRole("button", { name: "Skip for now" }).click()
  await expect(page.getByText("Total balance")).toBeVisible({ timeout: flowTimeout })
  const address = await page.evaluate(
    () => JSON.parse(localStorage.getItem("webwallet.identity")!).address as string,
  )
  expect(address).toMatch(/^0x/)
  return address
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
