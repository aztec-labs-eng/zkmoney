import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { mineBlocks, pacedMiner } from "../support/chain"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  wipeBrowserData,
} from "../support/browser"
import { fundSipaAddress } from "../support/l1"
import { onboard } from "../support/onboarding"
import {
  depositRecords,
  navigateTo,
  openDepositSheet,
  waitForDepositAddress,
  waitForDepositBroadcast,
} from "../support/wallet"

/**
 * Self-resolved deposit addresses take per-day nonce slots counting down from the top of the nonce
 * space, and a device with no local counter reads its floor off the chain: the wallet's own
 * `SIPA` events. So a second device must never re-derive an address the first one already
 * broadcast today.
 *
 * "Second device" here is the same passkey with every byte of origin storage wiped (localStorage,
 * IndexedDB, and the OPFS wallet database and PXE): a credential imported into a second Chromium context keeps its key but
 * loses its PRF, so no separate context can hold this wallet's master key.
 */

/** Slots device A broadcasts before device B derives, so B has several to skip past. */
const SLOTS_A = 3

/** What device A sends to each address, in tokens: a slot is broadcast once it is funded. */
const SLOT_FUNDING = 100n

/** Mirrors `MAX_NONCE` in sdk's sipaStealth.ts; the e2e cannot import the browser module graph. */
const MAX_NONCE = 1_000_000
const slotOf = (nonce: number) => MAX_NONCE - 1 - nonce

interface Derivation {
  address: string
  day: number
  nonce: number
  published: boolean
}

/** Every address this origin derived for itself, published once its broadcast landed. */
async function derivations(page: import("@playwright/test").Page): Promise<Derivation[]> {
  return (await depositRecords(page)).flatMap((r) =>
    r.slot
      ? [{ address: r.sipaAddress, ...r.slot, published: r.broadcast?.state === "landed" }]
      : [],
  )
}

/** The next slot of the latest day this device derived on, or null on a device that never did. */
async function slotCounter(page: import("@playwright/test").Page) {
  const derived = await derivations(page)
  if (derived.length === 0) return null
  const day = Math.max(...derived.map((d) => d.day))
  const next = Math.max(...derived.filter((d) => d.day === day).map((d) => slotOf(d.nonce))) + 1
  return { day, next }
}

test("a fresh device skips every deposit slot this account already broadcast today", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT * 2)
  const handle = suiteHandle("fd")
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, "device A")
  page.on("console", (m) => {
    if (m.text().includes("[sipaAddresses] slot floor")) console.log(`[floor] ${m.text()}`)
  })
  await onboard(page, handle, FLOW_TIMEOUT)

  // Device A: broadcast several slots today. The Deposit screen keeps one address until funds are
  // sent to it, and the wallet broadcasts an address once it sees its funds, so fund each address
  // and wait for its broadcast before opening the screen for the next.
  const seenA = new Map<string, Derivation>()
  const collectA = async () => {
    for (const d of await derivations(page)) seenA.set(d.address.toLowerCase(), d)
  }
  while (seenA.size < SLOTS_A) {
    await navigateTo(page, "Home")
    await navigateTo(page, "Deposit")
    const sipa = await waitForDepositAddress(page)
    await fundSipaAddress(sipa, SLOT_FUNDING * 10n ** 18n)
    await waitForDepositBroadcast(page, sipa)
    await collectA()
  }
  // Wait for every slot A derived to land: the wipe ends a broadcast still in flight, and B would
  // take its slot.
  const mine = pacedMiner()
  await expect
    .poll(
      async () => {
        await collectA()
        if ([...seenA.values()].every((d) => d.published)) return true
        await mine()
        return false
      },
      { timeout: 300_000, intervals: [1_000] },
    )
    .toBe(true)
  const derivedA = [...seenA.values()]
  const counterA = await slotCounter(page)
  expect(counterA).not.toBeNull()
  // The sandbox chain clock runs fast enough to cross UTC midnight mid-run, and slots restart at
  // midnight by design, so every comparison below holds only within one chain day.
  test.skip(
    derivedA.some((d) => d.day !== counterA!.day),
    "the chain day changed while device A derived",
  )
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
  // registration installed it on, recovers the account from the L1 Registry, and names it from
  // the passkey's user handle.
  await wipeBrowserData(context, page)
  forwardBrowserProblems(page, "device B")
  await page.goto("/")
  await expect(page.getByTestId("create-wallet")).toBeVisible({ timeout: 180_000 })
  await page.goto("/enter")
  await continueSignIn(page, 180_000)
  await afterOnePrompt(page, page.getByText(/^(Balance|Main account)$/i), 180_000)

  // Open the address sheet straight away: B derives its address through the chain floor.
  await navigateTo(page, "Deposit")
  await openDepositSheet(page, 300_000)
  await expect(page.getByRole("alertdialog")).toHaveCount(0)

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
  test.skip(counterB!.day !== counterA!.day, "the chain day changed between devices A and B")

  // The floor is what A BROADCAST: every slot A derived has landed by now, so B takes none of them.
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
