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
import { homeScreen } from "../support/wallet"

/**
 * The local route on a real Chromium ceremony: an account made on a phone, then opened on a laptop
 * with the laptop's own copy of the passkey. The phone's `internal` authenticator stays on the page;
 * only the posture changes, over the page's CDP session, the way a synced passkey reads on the Mac
 * it synced to. Both ways into the sign-in screen — the remembered account's row, reached by
 * scrolling a list a hundred accounts long, and a typed tag's Login — and an unlock each cost one
 * prompt, and the slot the phone bound stays `second` — the local read is verified against the
 * record, never rebound. An account the laptop made on its own manager, then opened the same way,
 * is `laptop-creation.spec.ts`.
 */

const IDENTITY_MAP_KEY = "obsidion.obsidion_web_passkey_identity_map"
const { defaultBrowserType: _phoneBrowser, ...phoneDevice } = devices["iPhone 15"]

const DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/126.0.0.0 Safari/537.36"
/** How many accounts the sign-in screen shows at once; the rest scroll. */
const VISIBLE_ROWS = 5

const home = (page: Page) => homeScreen(page)

async function logOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Log out" }).click()
  await page.getByRole("button", { name: "Log out" }).last().click()
  await expect(page).toHaveURL(/\/claim$/, { timeout: 60_000 })
}

/**
 * A hundred remembered accounts newer than the real one, so its row sits well beyond the fifth:
 * copies of the real record under fresh ids, tags and wallets, which the screen lists but no passkey
 * holds. Each needs its own wallet: the screen lists one row per wallet.
 */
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

/** Drop the real record's tag, so the screen no longer lists it and a typed tag has to be read. */
async function forgetRow(page: Page, handle: string): Promise<void> {
  const map = await readIdentityMap(page)
  const real = Object.values(map.entries).find((entry) => entry.usertag === handle)
  if (!real) throw new Error(`no remembered account for @${handle}`)
  delete real.usertag
  await writeWalletKey(page, IDENTITY_MAP_KEY, JSON.stringify(map))
}

/** The slot this browser's record binds the active passkey to. */
async function recordedSlot(page: Page): Promise<string | undefined> {
  const raw = await readWalletKey(page, IDENTITY_MAP_KEY)
  if (!raw) return undefined
  const map = JSON.parse(raw) as { entries: Record<string, { prfSlot?: string }> }
  const credentialId = await readWalletKey(page, "webwallet.credentialId")
  return credentialId ? map.entries[credentialId]?.prfSlot : undefined
}

/**
 * Turn the phone page into a laptop without touching its authenticator: Client Hints say not
 * mobile, the user-agent string says Mac, and the window is a laptop's — at the phone's width the
 * wallet keeps its phone layout, where Log out sits behind the menu instead of in the header. The
 * wallet reads posture on each load, so a reload is what makes it take.
 */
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
  // Everything the descriptor carries except the browser it names: the CDP virtual authenticator
  // is Chromium-only, and Playwright refuses `defaultBrowserType` inside a group.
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

    // Same page, same authenticator, now a laptop. The credential must survive the switch: a fresh
    // authenticator would be empty, and nothing could restore it.
    await becomeLaptop(page, authenticator)
    await expect(home(page)).toBeVisible({ timeout: 180_000 })

    // Sign out, then back in from the remembered account's row: the list holds a hundred newer
    // accounts, shows five, and scrolls to this one — one click, one prompt for this computer's
    // copy, Home.
    await logOut(page)
    await rememberManyNewer(page, handle)
    const beforeRow = await assertionCount(authenticator)
    await page.goto("/enter")
    const list = page.getByTestId("sign-in-accounts")
    await expect(list).toBeVisible({ timeout: 120_000 })
    const rows = page.getByTestId("sign-in-account")
    await expect(rows).toHaveCount(101)
    // The sheet scales in: both boxes are read once it has landed, or each comes from another frame.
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
    // The controls sit below the box, not below the hundredth row.
    const loginBox = (await page.getByTestId("sign-in-login").boundingBox())!
    expect(loginBox.y).toBeGreaterThanOrEqual(listBox.y + listBox.height)
    const mine = rows.filter({ hasText: `@${handle}` })
    await expect(mine).toHaveCount(1)
    await mine.scrollIntoViewIfNeeded()
    await mine.click()
    await expect(home(page)).toBeVisible({ timeout: 180_000 })
    expect(await assertionCount(authenticator)).toBe(beforeRow + 1)
    // The local read was verified against the record, not rebound to the local slot.
    expect(await recordedSlot(page)).toBe("second")

    // Sign out again and type the tag. While the list still shows it, the field says so and Login
    // stays off; once the row is forgotten, Login enables when the tag resolves, and its one click
    // is the one prompt.
    await logOut(page)
    const beforeTyped = await assertionCount(authenticator)
    await page.goto("/enter")
    const field = page.getByTestId("sign-in-start").getByRole("textbox", { name: "Your tag" })
    await field.fill(handle)
    await expect(page.getByTestId("by-tag-listed")).toBeVisible({ timeout: 120_000 })
    const login = page.getByTestId("sign-in-login")
    await expect(login).toBeDisabled()
    await forgetRow(page, handle)
    await page.goto("/enter")
    await field.fill(handle)
    await expect(login).toBeEnabled({ timeout: 120_000 })
    await login.click()
    await expect(home(page)).toBeVisible({ timeout: 180_000 })
    expect(await assertionCount(authenticator)).toBe(beforeTyped + 1)

    // Drop the cached key: a reload lands on the unlock pane, and this computer's copy unlocks in one
    // prompt.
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
