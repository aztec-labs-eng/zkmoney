import { FIRST_LOAD_MS, passReadyCard } from "../support/onboarding"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { devices, expect, test, type Page } from "../support/test"
import {
  addVirtualAuthenticator,
  continuePastPhoneSteps,
  forwardBrowserProblems,
  readWalletKey,
} from "../support/browser"

const IDENTITY_MAP_KEY = "obsidion.obsidion_web_passkey_identity_map"

const { defaultBrowserType: _phoneBrowser, ...phoneDevice } = devices["iPhone 15"]

type IdentityMap = {
  entries: Record<string, { prfSlot?: string; isMskRoot?: boolean; authenticatorType?: string }>
}

const readIdentityMap = async (page: Page) => {
  const raw = await readWalletKey(page, IDENTITY_MAP_KEY)
  return raw ? (JSON.parse(raw) as IdentityMap) : null
}

async function startCreation(page: Page, browser: "laptop" | "phone", caseId: string) {
  const handle = suiteHandle(caseId)
  await page.goto(`/claim/${handle}`)
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible({
    timeout: FIRST_LOAD_MS,
  })
  await page.getByTestId("unlock-access").click()
  await expect(
    page.getByRole("heading", { name: /Get instant access|Activate account/ }),
  ).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(`@${handle}`)).toBeVisible()
  await page.getByRole("button", { name: /^Deposit/ }).click()
  if (browser === "laptop") await continuePastPhoneSteps(page)
  await passReadyCard(page)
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
    await startCreation(page, "laptop", "pplaptop-roaming")
    await expectRecordedSlot(page, "first")
  })
})

test.describe("phone", () => {
  test.use(phoneDevice)

  test("its own passkey binds the account to slot second", async ({ context, page }) => {
    test.setTimeout(300_000)
    await addVirtualAuthenticator(context, page, "phone")
    forwardBrowserProblems(page)
    await startCreation(page, "phone", "ppphone-platform")
    await expectRecordedSlot(page, "second")
  })

  test("a phone takes a security key, binding the cross-device slot", async ({ context, page }) => {
    test.setTimeout(120_000)
    await addVirtualAuthenticator(context, page, "laptop")
    forwardBrowserProblems(page)
    await startCreation(page, "phone", "ppphone-roaming")
    await expectRecordedSlot(page, "first")
  })
})
