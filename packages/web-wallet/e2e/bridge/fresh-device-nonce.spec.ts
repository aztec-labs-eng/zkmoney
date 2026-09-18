import { expect, test } from "@playwright/test"
import { mineBlocks } from "../support/chain"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  continuePastPhoneSteps,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  wipeBrowserData,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import { depositRecords, navigateTo, SIPA_POOL_TARGET, waitForDepositPool } from "../support/wallet"

/**
 * Self-resolved deposit addresses take per-day nonce slots counting down from the top of the nonce
 * space, and a device with no local counter reads its floor off the chain: the wallet's own
 * broadcast SIPA notes. So a second device must never re-derive an address the first one already
 * broadcast today.
 *
 * "Second device" here is the same passkey with every byte of origin storage wiped (localStorage,
 * IndexedDB, the OPFS PXE): a credential imported into a second Chromium context keeps its key but
 * loses its PRF, so no separate context can hold this wallet's master key.
 */

/** Slots device A broadcasts before device B derives, so B has several to skip past. */
const SLOTS_A = 3

/** Mirrors `MAX_NONCE` in sdk's sipaStealth.ts; the e2e cannot import the browser module graph. */
const MAX_NONCE = 1_000_000
const slotOf = (nonce: number) => MAX_NONCE - 1 - nonce

interface Derivation {
  address: string
  day: number
  nonce: number
  published: boolean
}

/** Every derivation this origin holds: the handed-out slot entry plus the pre-broadcast pool. */
function derivations(page: import("@playwright/test").Page): Promise<Derivation[]> {
  return page.evaluate(() =>
    Object.keys(localStorage)
      .filter((k) => k.startsWith("webwallet.sipa.address."))
      .flatMap((k) => {
        const parsed = JSON.parse(localStorage.getItem(k) ?? "null")
        return (Array.isArray(parsed) ? parsed : parsed ? [parsed] : []) as {
          address: string
          day: number
          nonce: number
          published: boolean
        }[]
      }),
  )
}

/** The per-account slot counter, `{ day, next }`, or null on a device that never derived. */
function slotCounter(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const key = Object.keys(localStorage).find(
      (k) => k.startsWith("webwallet.sipa.") && k.endsWith(".slot"),
    )
    return key ? (JSON.parse(localStorage.getItem(key)!) as { day: number; next: number }) : null
  })
}

test("a fresh device skips every deposit slot this account already broadcast today", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT * 2)
  const handle = `fd${Date.now().toString(36)}`
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, "device A")
  page.on("console", (m) => {
    if (m.text().includes("[sipaGateway] slot floor")) console.log(`[floor] ${m.text()}`)
  })
  await onboard(page, handle, FLOW_TIMEOUT)

  // Device A: broadcast several slots today. The pool holds one address, so hand addresses out
  // until enough have been broadcast; each hand-out pops the pool and the refill broadcasts the
  // next. The slot entry only keeps the latest hand-out, so collect after every refill.
  await waitForDepositPool(page, SIPA_POOL_TARGET)
  const seenA = new Map<string, Derivation>()
  const collectA = async () => {
    for (const d of await derivations(page)) seenA.set(d.address.toLowerCase(), d)
  }
  await collectA()
  await navigateTo(page, "Deposit")
  await page
    .getByRole("button", { name: "Got it!" })
    .click({ timeout: 15_000 })
    .catch(() => {})
  // Opening the screen already handed one out.
  await expect(page.getByTestId("deposit-address")).toBeVisible({ timeout: 300_000 })
  await waitForDepositPool(page, SIPA_POOL_TARGET)
  await collectA()
  while (seenA.size < SLOTS_A) {
    await page.getByRole("button", { name: "Generate", exact: true }).click({ timeout: 15_000 })
    await expect(page.getByTestId("deposit-address")).toBeVisible({ timeout: 300_000 })
    await waitForDepositPool(page, SIPA_POOL_TARGET)
    await collectA()
  }
  const derivedA = [...seenA.values()]
  const counterA = await slotCounter(page)
  expect(counterA).not.toBeNull()
  expect(derivedA.length).toBeGreaterThanOrEqual(SLOTS_A)
  // The descending scheme is live: every slot A took sits below its counter.
  for (const d of derivedA) {
    expect(d.day).toBe(counterA!.day)
    expect(slotOf(d.nonce)).toBeLessThan(counterA!.next)
  }
  console.log(
    `[device A] day ${counterA!.day}, next slot ${counterA!.next}, slots ${derivedA
      .map((d) => slotOf(d.nonce))
      .sort((a, b) => a - b)
      .join(",")}`,
  )

  // A fresh PXE reads a note only once the tip is two blocks past it.
  await mineBlocks(2)

  // Device B: same passkey, nothing local. /enter settles the passkey key from the L1 account
  // registration installed it on, then recovers the account from the L1 Registry.
  await wipeBrowserData(context, page)
  forwardBrowserProblems(page, "device B")
  await page.goto("/")
  await expect(page.getByTestId("unlock-access")).toBeVisible({ timeout: 180_000 })
  await page.goto("/enter")
  await continuePastPhoneSteps(page, 180_000)
  const accountFound = page.getByRole("textbox", { name: "Your tag" })
  await afterOnePrompt(page, accountFound, 180_000)
  await accountFound.fill(handle)
  await page.getByRole("button", { name: "Login" }).click()
  await expect(page.getByText("Balance", { exact: true })).toBeVisible({ timeout: 180_000 })

  // Generate straight away, while B's background refill is most likely mid-proof: a user flow
  // waits that proof out instead of dying on the proving single-flight.
  await navigateTo(page, "Deposit")
  await page
    .getByRole("button", { name: "Got it!" })
    .click({ timeout: 15_000 })
    .catch(() => {})
  await page
    .getByRole("button", { name: "Generate", exact: true })
    .click({ timeout: 15_000 })
    .catch(() => {})
  await expect(page.getByTestId("deposit-address")).toBeVisible({ timeout: 300_000 })
  await expect(page.getByRole("alertdialog")).toHaveCount(0)

  // B's background refill derives through the chain floor as well.
  await waitForDepositPool(page, 1)

  // The deposit sync discovers A's broadcasts on this device too: one record per note.
  await expect
    .poll(
      async () => {
        const known = new Set((await depositRecords(page)).map((r) => r.sipaAddress.toLowerCase()))
        return derivedA.filter((d) => d.published && known.has(d.address.toLowerCase())).length
      },
      { timeout: 180_000, intervals: [2_000] },
    )
    .toBeGreaterThanOrEqual(SLOTS_A)

  const derivedB = await derivations(page)
  const counterB = await slotCounter(page)
  expect(counterB).not.toBeNull()
  console.log(
    `[device B] day ${counterB!.day}, next slot ${counterB!.next}, slots ${derivedB
      .map((d) => slotOf(d.nonce))
      .sort((a, b) => a - b)
      .join(",")}`,
  )
  // Same chain day, or the comparison means nothing (slots restart at midnight by design).
  expect(counterB!.day).toBe(counterA!.day)

  // The floor is what A BROADCAST, not what it derived: a slot whose publish never landed has no
  // note on chain and is free for any device to take.
  const publishedA = new Set(derivedA.filter((d) => d.published).map((d) => slotOf(d.nonce)))
  const addressesA = new Set(derivedA.map((d) => d.address.toLowerCase()))
  expect(publishedA.size).toBeGreaterThanOrEqual(SLOTS_A)
  // No burnt slot: every slot A's counter handed out was broadcast.
  expect([...publishedA].sort((a, b) => a - b)).toEqual([...Array(counterA!.next).keys()])
  expect(derivedB.length).toBeGreaterThan(0)
  for (const d of derivedB) {
    expect(addressesA.has(d.address.toLowerCase())).toBe(false)
    expect(publishedA.has(slotOf(d.nonce))).toBe(false)
  }
})
