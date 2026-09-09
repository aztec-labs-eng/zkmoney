import { devices, expect, test, type Page } from "@playwright/test"
import {
  addVirtualAuthenticator,
  continuePastPhoneSteps,
  forwardBrowserProblems,
} from "../support/browser"

/**
 * The passkey policy on a real Chromium ceremony. A laptop asks a roaming authenticator (the
 * phone's stand-in) and binds the account to slot `first`; a phone keeps its own and binds to
 * `second`; a phone answered by another device is refused before anything is written. Only the
 * creation step runs — the claim behind it is another spec's job.
 *
 * The mirror case, a laptop answered by its own platform authenticator, is not here: Chromium
 * filters authenticators by the requested attachment, so a cross-device request is never offered
 * the internal one and the sheet waits for a device that will not arrive — the wallet's refusal
 * never runs, and nothing fails either. That route check is covered against the ceremony's own
 * responses in the passkey route matrix.
 */

const IDENTITY_MAP_KEY = "obsidion.obsidion_web_passkey_identity_map"

const { defaultBrowserType: _phoneBrowser, ...phoneDevice } = devices["iPhone 15"]

type IdentityMap = {
  entries: Record<string, { prfSlot?: string; isMskRoot?: boolean; authenticatorType?: string }>
}

const readIdentityMap = (page: Page) =>
  page.evaluate((key) => {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as IdentityMap) : null
  }, IDENTITY_MAP_KEY)

/** Drive the claim wizard to the passkey ceremony; a laptop browser stops at the phone steps first. */
async function startCreation(page: Page, browser: "laptop" | "phone") {
  const handle = `pp${Date.now().toString(36)}`
  await page.goto(`/claim/${handle}`)
  await expect(page.getByRole("heading", { name: "You're in!" })).toBeVisible({ timeout: 15_000 })
  await page.getByTestId("unlock-access").click()
  // The registration sheet's title depends on whether the name is free; the pill names the handle.
  await expect(
    page.getByRole("heading", { name: /Get instant access|Activate account/ }),
  ).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(`@${handle}`)).toBeVisible()
  await page.getByRole("button", { name: /^Deposit/ }).click()
  if (browser === "laptop") await continuePastPhoneSteps(page)
}

/**
 * Chromium filters authenticators by the requested attachment, so a virtual authenticator of the
 * other class may never be offered and the ceremony ends in NotAllowedError before the wallet's own
 * route check runs. Either way the outcome that matters is the same: refused, nothing written.
 */
async function expectRefused(page: Page, walletCopy: RegExp) {
  await expect(
    page.getByText(new RegExp(`${walletCopy.source}|passkey prompt was closed`)),
  ).toBeVisible({ timeout: 90_000 })
  expect(await readIdentityMap(page)).toBeNull()
}

async function expectRecordedSlot(page: Page, slot: "first" | "second") {
  await expect
    .poll(async () => Object.values((await readIdentityMap(page))?.entries ?? {})[0]?.prfSlot, {
      timeout: 180_000,
    })
    .toBe(slot)
  const entry = Object.values((await readIdentityMap(page))!.entries)[0]!
  expect(entry.isMskRoot).toBe(true)
  expect(entry.authenticatorType).toBe("platform")
}

test.describe("laptop", () => {
  test("a passkey answered by a roaming authenticator binds the account to slot first", async ({
    context,
    page,
  }) => {
    test.setTimeout(300_000)
    await addVirtualAuthenticator(context, page, "laptop")
    forwardBrowserProblems(page)
    await startCreation(page, "laptop")
    await expectRecordedSlot(page, "first")
  })
})

test.describe("phone", () => {
  // Everything the descriptor carries except the browser it names: it asks for WebKit, the CDP
  // virtual authenticator is Chromium-only, and Playwright refuses `defaultBrowserType` inside a
  // group because changing it forces a new worker.
  test.use(phoneDevice)

  test("its own passkey binds the account to slot second", async ({ context, page }) => {
    test.setTimeout(300_000)
    await addVirtualAuthenticator(context, page, "phone")
    forwardBrowserProblems(page)
    await startCreation(page, "phone")
    await expectRecordedSlot(page, "second")
  })

  test("a passkey answered by another device is refused and nothing is written", async ({
    context,
    page,
  }) => {
    test.setTimeout(120_000)
    await addVirtualAuthenticator(context, page, "laptop")
    forwardBrowserProblems(page)
    await startCreation(page, "phone")
    await expectRefused(page, /this phone's own passkey/)
  })
})
