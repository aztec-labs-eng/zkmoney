import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "../support/test"
import {
  addVirtualAuthenticator,
  assertionCount,
  becomeWindowsLaptop,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  lastCreateRequest,
  readWalletKey,
  writeWalletKey,
} from "../support/browser"
import { expectRegistrationSheet, FIRST_LOAD_MS, onboard } from "../support/onboarding"
import { homeScreen } from "../support/wallet"

/**
 * Laptop creation on a real Chromium ceremony. A Windows laptop whose Chrome answers Client Hints
 * is offered its own password manager first, and an `internal` virtual authenticator stands in
 * for one (the e2e build admits its provider id). The request the wallet issues asks this device
 * and names no key, the account binds slot `second`, and a later sign-in on the same laptop opens
 * the wallet with that passkey. The Apple floor and the named-manager verdicts run against the
 * ceremony's own responses in the unit suites and on real managers in the release gates; this
 * spec covers the request shape, the slot, the fresh sign-in, and the device-bound refusal's way
 * to the phone.
 */

const IDENTITY_MAP_KEY = "obsidion.obsidion_web_passkey_identity_map"

type IdentityMap = {
  entries: Record<string, { prfSlot?: string; isMskRoot?: boolean; authenticatorType?: string }>
}

const home = (page: Page) => homeScreen(page)

/** This browser's record of the active passkey. */
async function activeRecord(page: Page) {
  const raw = await readWalletKey(page, IDENTITY_MAP_KEY)
  const credentialId = await readWalletKey(page, "webwallet.credentialId")
  if (!raw || !credentialId) return undefined
  return (JSON.parse(raw) as IdentityMap).entries[credentialId]
}

/** The claim wizard up to the creation sheet, on a laptop the policy lets create here. */
async function toCreationSheet(page: Page, handle: string): Promise<void> {
  await page.goto(`/claim/${handle}`)
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible({
    timeout: FIRST_LOAD_MS,
  })
  await page.getByTestId("unlock-access").click()
  await expectRegistrationSheet(page, handle)
  await page.getByRole("button", { name: /^Deposit/ }).click()
  await expect(page.getByTestId("phone-steps")).toHaveAttribute("data-choice", "computer", {
    timeout: 60_000,
  })
}

test.describe("laptop creation", () => {
  test("a laptop creates on its own manager, binds slot second, and signs in with it later", async ({
    context,
    page,
  }) => {
    test.setTimeout(FLOW_TIMEOUT)
    const handle = suiteHandle("lc")
    const authenticator = await addVirtualAuthenticator(context, page, "laptop-local")
    await becomeWindowsLaptop(authenticator)
    forwardBrowserProblems(page)
    await onboard(page, handle, FLOW_TIMEOUT, { route: "local" })

    // The wallet asked this device for its own managers, on the browser's default timeout and
    // without the hints the e2e build drops.
    expect(await lastCreateRequest(page)).toEqual({ authenticatorAttachment: "platform" })
    const record = await activeRecord(page)
    expect(record?.prfSlot).toBe("second")
    expect(record?.isMskRoot).toBe(true)
    expect(record?.authenticatorType).toBe("platform")

    // Drop the cached key: a reload lands on the unlock pane, and this computer's passkey unlocks
    // the wallet in one prompt.
    await writeWalletKey(page, "webwallet.msk", null)
    const before = await assertionCount(authenticator)
    await page.reload()
    await expect(page.getByRole("button", { name: "Unlock with passkey" })).toBeVisible({
      timeout: 180_000,
    })
    await continueSignIn(page, 120_000)
    await expect(home(page)).toBeVisible({ timeout: 180_000 })
    expect(await assertionCount(authenticator)).toBe(before + 1)
    expect((await activeRecord(page))?.prfSlot).toBe("second")
  })

  test("a manager that cannot back the passkey up is refused, with the phone a tap away", async ({
    context,
    page,
  }) => {
    test.setTimeout(300_000)
    const handle = suiteHandle("lc-bound")
    const authenticator = await addVirtualAuthenticator(context, page, "laptop-local", {
      backupEligible: false,
    })
    await becomeWindowsLaptop(authenticator)
    forwardBrowserProblems(page)
    await toCreationSheet(page, handle)
    await page.getByTestId("phone-steps-continue").click()

    const card = page.getByTestId("create-refused")
    await expect(card).toBeVisible({ timeout: 120_000 })
    await expect(card).toHaveAttribute("data-reason", "DeviceBoundPasskeyError")
    await expect(card).toContainText("Google Password Manager")
    await expect(card.getByTestId("passkey-leftover")).toBeVisible()
    // The one way out: the picker again, on the phone or a key, with this computer a pick away.
    await card.getByTestId("create-choose-again").click()
    await expect(page.getByTestId("phone-steps-continue")).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId("phone-steps")).toHaveAttribute("data-choice", "phone-or-key")
    await page.getByTestId("phone-steps-choice").click()
    await page.getByTestId("phone-steps-option-computer").click()
    await expect(page.getByTestId("phone-steps")).toHaveAttribute("data-choice", "computer")
  })
})
