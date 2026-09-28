import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { devices, expect, test, type Page } from "@playwright/test"
import {
  addVirtualAuthenticator,
  assertionCount,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  type VirtualAuthenticator,
  walletKey,
} from "../support/browser"
import { onboard } from "../support/onboarding"

/**
 * The local route on a real Chromium ceremony: an account made on a phone, then opened on a laptop
 * with the laptop's own copy of the passkey. The phone's `internal` authenticator stays on the page;
 * only the posture changes, over the page's CDP session, the way a synced passkey reads on the Mac
 * it synced to. Both ways into the sign-in screen — the remembered account's row, reached by
 * scrolling a list a hundred accounts long, and a typed tag's Login — and an unlock each cost one
 * prompt, and the slot the phone bound stays `second` — the local read is verified against the
 * record, never rebound.
 */

const IDENTITY_MAP_KEY = "obsidion.obsidion_web_passkey_identity_map"
const { defaultBrowserType: _phoneBrowser, ...phoneDevice } = devices["iPhone 15"]

const DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/126.0.0.0 Safari/537.36"
/** How many accounts the sign-in screen shows at once; the rest scroll. */
const VISIBLE_ROWS = 5

const home = (page: Page) => page.getByText("Balance", { exact: true })

async function logOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Log out" }).click()
  await page.getByRole("button", { name: "Log out" }).last().click()
  await expect(page).toHaveURL(/\/claim$/, { timeout: 60_000 })
}

/**
 * A hundred remembered accounts newer than the real one, so its row sits well beyond the fifth:
 * copies of the real record under fresh ids and tags, which the screen lists but no passkey holds.
 */
async function rememberManyNewer(page: Page, handle: string): Promise<void> {
  await page.evaluate(
    ({ mapKey, tag }) => {
      const map = JSON.parse(localStorage.getItem(mapKey)!) as {
        entries: Record<string, { credentialId: string; usertag?: string; createdAt: number }>
      }
      const real = Object.values(map.entries).find((entry) => entry.usertag === tag)
      if (!real) throw new Error(`no remembered account for @${tag}`)
      for (let i = 1; i <= 100; i++) {
        const credentialId = `seed-${i}`
        map.entries[credentialId] = {
          ...real,
          credentialId,
          usertag: `seed${i}`,
          createdAt: real.createdAt + i,
        }
      }
      localStorage.setItem(mapKey, JSON.stringify(map))
    },
    { mapKey: await walletKey(IDENTITY_MAP_KEY), tag: handle },
  )
}

/** Drop the real record's tag, so the screen no longer lists it and a typed tag has to be read. */
async function forgetRow(page: Page, handle: string): Promise<void> {
  await page.evaluate(
    ({ mapKey, tag }) => {
      const map = JSON.parse(localStorage.getItem(mapKey)!) as {
        entries: Record<string, { usertag?: string }>
      }
      const real = Object.values(map.entries).find((entry) => entry.usertag === tag)
      if (!real) throw new Error(`no remembered account for @${tag}`)
      delete real.usertag
      localStorage.setItem(mapKey, JSON.stringify(map))
    },
    { mapKey: await walletKey(IDENTITY_MAP_KEY), tag: handle },
  )
}

/** The slot this browser's record binds the active passkey to. */
async function recordedSlot(page: Page): Promise<string | undefined> {
  return page.evaluate(
    ({ mapKey, credentialKey }) => {
      const raw = localStorage.getItem(mapKey)
      if (!raw) return undefined
      const map = JSON.parse(raw) as { entries: Record<string, { prfSlot?: string }> }
      const credentialId = localStorage.getItem(credentialKey)
      return credentialId ? map.entries[credentialId]?.prfSlot : undefined
    },
    {
      mapKey: await walletKey(IDENTITY_MAP_KEY),
      credentialKey: await walletKey("webwallet.credentialId"),
    },
  )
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
    await page.evaluate((key) => localStorage.removeItem(key), await walletKey("webwallet.msk"))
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
