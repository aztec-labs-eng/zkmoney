import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { devices, expect, test, type Page } from "../support/test"
import {
  addVirtualAuthenticator,
  assertionCount,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readWalletKey,
  type VirtualAuthenticator,
  writeWalletKey,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import { homeScreen, logOut } from "../support/wallet"

const IDENTITY_MAP_KEY = "obsidion.obsidion_web_passkey_identity_map"
const { defaultBrowserType: _phoneBrowser, ...phoneDevice } = devices["iPhone 15"]

const DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/126.0.0.0 Safari/537.36"
const VISIBLE_ROWS = 5

const home = (page: Page) => homeScreen(page)

type RememberedEntry = {
  credentialId: string
  usertag?: string
  l2Address: string
  createdAt: number
}

async function readIdentityMap(page: Page) {
  return JSON.parse((await readWalletKey(page, IDENTITY_MAP_KEY))!) as {
    entries: Record<string, RememberedEntry>
  }
}

async function rememberManyNewer(page: Page, handle: string): Promise<void> {
  const map = await readIdentityMap(page)
  const real = Object.values(map.entries).find((entry) => entry.usertag === handle)
  if (!real) throw new Error(`no remembered account for @${handle}`)
  for (let i = 1; i <= 100; i++) {
    const credentialId = `seed-${i}`
    map.entries[credentialId] = {
      ...real,
      credentialId,
      usertag: `seed${i}`,
      l2Address: `0x${i.toString(16).padStart(64, "0")}`,
      createdAt: real.createdAt + i,
    }
  }
  await writeWalletKey(page, IDENTITY_MAP_KEY, JSON.stringify(map))
}

async function forgetRow(page: Page, handle: string): Promise<void> {
  const map = await readIdentityMap(page)
  const real = Object.values(map.entries).find((entry) => entry.usertag === handle)
  if (!real) throw new Error(`no remembered account for @${handle}`)
  delete real.usertag
  await writeWalletKey(page, IDENTITY_MAP_KEY, JSON.stringify(map))
}

async function recordedSlot(page: Page): Promise<string | undefined> {
  const raw = await readWalletKey(page, IDENTITY_MAP_KEY)
  if (!raw) return undefined
  const map = JSON.parse(raw) as { entries: Record<string, { prfSlot?: string }> }
  const credentialId = await readWalletKey(page, "webwallet.credentialId")
  return credentialId ? map.entries[credentialId]?.prfSlot : undefined
}

async function becomeLaptop(page: Page, { cdp }: VirtualAuthenticator): Promise<void> {
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent: DESKTOP_UA,
    userAgentMetadata: {
      brands: [{ brand: "Chromium", version: "126" }],
      fullVersion: "126.0.0.0",
      platform: "macOS",
      platformVersion: "10.15.7",
      architecture: "x86",
      model: "",
      mobile: false,
    },
  })
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.reload()
  expect(
    await page.evaluate(
      () =>
        (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile,
    ),
    "the page still reports itself as mobile after the switch",
  ).toBe(false)
}

test.describe("local route", () => {
  test.use(phoneDevice)

  test("a phone-made account opens on a laptop with this computer's passkey, one prompt each", async ({
    context,
    page,
  }) => {
    test.setTimeout(FLOW_TIMEOUT)
    const handle = suiteHandle("ls")
    const authenticator = await addVirtualAuthenticator(context, page, "phone")
    forwardBrowserProblems(page)
    await onboard(page, handle, FLOW_TIMEOUT, { posture: "phone" })
    expect(await recordedSlot(page)).toBe("second")

    await becomeLaptop(page, authenticator)
    await expect(home(page)).toBeVisible({ timeout: 180_000 })

    await logOut(page)
    await rememberManyNewer(page, handle)
    const beforeRow = await assertionCount(authenticator)
    await page.goto("/enter")
    const list = page.getByTestId("sign-in-accounts")
    await expect(list).toBeVisible({ timeout: 120_000 })
    const rows = page.getByTestId("sign-in-account")
    await expect(rows).toHaveCount(101)
    await page.evaluate(() =>
      Promise.allSettled(
        document
          .getAnimations()
          .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
          .map((animation) => animation.finished),
      ),
    )
    const rowBox = (await rows.first().boundingBox())!
    const listBox = (await list.boundingBox())!
    expect(listBox.height).toBeLessThanOrEqual(VISIBLE_ROWS * rowBox.height + 2)
    expect(listBox.height).toBeGreaterThan((VISIBLE_ROWS - 1) * rowBox.height)
    const loginBox = (await page.getByTestId("sign-in-login").boundingBox())!
    expect(loginBox.y).toBeGreaterThanOrEqual(listBox.y + listBox.height)
    const mine = rows.filter({ hasText: `@${handle}` })
    await expect(mine).toHaveCount(1)
    await mine.scrollIntoViewIfNeeded()
    await mine.click()
    await expect(home(page)).toBeVisible({ timeout: 180_000 })
    expect(await assertionCount(authenticator)).toBe(beforeRow + 1)
    expect(await recordedSlot(page)).toBe("second")

    await logOut(page)
    const beforeTyped = await assertionCount(authenticator)
    await page.goto("/enter")
    const field = page.getByTestId("sign-in-start").getByRole("textbox", { name: "Your tag" })
    const login = page.getByTestId("sign-in-login")
    await field.fill(handle)
    await expect(login).toBeEnabled({ timeout: 120_000 })
    await login.click()
    await expect(page.getByTestId("by-tag-listed")).toBeVisible({ timeout: 120_000 })
    await expect(login).toBeDisabled()
    await forgetRow(page, handle)
    await page.goto("/enter")
    await field.fill(handle)
    await expect(login).toBeEnabled({ timeout: 120_000 })
    await login.click()
    await expect(home(page)).toBeVisible({ timeout: 180_000 })
    expect(await assertionCount(authenticator)).toBe(beforeTyped + 1)

    await writeWalletKey(page, "webwallet.msk", null)
    const beforeUnlock = await assertionCount(authenticator)
    await page.reload()
    await expect(page.getByRole("button", { name: "Unlock with passkey" })).toBeVisible({
      timeout: 180_000,
    })
    await continueSignIn(page, 120_000)
    await expect(home(page)).toBeVisible({ timeout: 180_000 })
    expect(await assertionCount(authenticator)).toBe(beforeUnlock + 1)
  })
})
