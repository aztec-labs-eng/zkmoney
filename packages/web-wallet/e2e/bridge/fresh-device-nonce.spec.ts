import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "@playwright/test"
import { mineBlocks } from "../support/chain"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  wipeBrowserData,
  walletEntries,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import {
  depositRecords,
  navigateTo,
  openDepositSheet,
  SIPA_POOL_TARGET,
  waitForDepositAddress,
  waitForDepositPool,
} from "../support/wallet"

/**
 * Self-resolved deposit addresses take sequential nonces counting up from 0 for the account's life, and a device with no local
 * counter reads its floor off the chain: the wallet's own `SIPA` events. So a second device must never re-derive an
 * address the first one already broadcast.
 *
 * "Second device" here is the same passkey with every byte of origin storage wiped (localStorage,
 * IndexedDB, and the OPFS wallet database and PXE): a credential imported into a second Chromium context keeps its key but
 * loses its PRF, so no separate context can hold this wallet's master key.
 */

/** Nonces device A broadcasts before device B derives, so B has several to skip past. */
const NONCES_A = 3

interface Derivation {
  address: string
  day: number
  nonce: number
  published: boolean
}

/** Every derivation this origin holds: the handed-out slot entry plus the pre-broadcast pool. */
async function derivations(page: import("@playwright/test").Page): Promise<Derivation[]> {
  return Object.values(await walletEntries(page, "webwallet.sipa.address.")).flatMap((raw) => {
    const parsed = JSON.parse(raw) as Derivation | Derivation[] | null
    return Array.isArray(parsed) ? parsed : parsed ? [parsed] : []
  })
}

/** The per-account nonce counter, `{ next }`, or null on a device that never derived. */
async function nonceCounter(page: import("@playwright/test").Page) {
  const [raw] = Object.entries(await walletEntries(page, "webwallet.sipa."))
    .filter(([k]) => k.endsWith(".nonce"))
    .map(([, v]) => v)
  return raw ? (JSON.parse(raw) as { next: number }) : null
}

test("a fresh device skips every deposit nonce this account already broadcast", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT * 2)
  const handle = suiteHandle("fd")
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, "device A")
  page.on("console", (m) => {
    if (m.text().includes("[sipaGateway] nonce floor")) console.log(`[floor] ${m.text()}`)
  })
  await onboard(page, handle, FLOW_TIMEOUT)

  // Device A: broadcast several nonces. The pool holds one address, and opening the Deposit
  // screen pops it (the screen shows the address, not Generate), so open it once per nonce; the
  // refill broadcasts the next. The slot entry only keeps the latest hand-out, so collect after
  // every refill.
  await waitForDepositPool(page, SIPA_POOL_TARGET)
  const seenA = new Map<string, Derivation>()
  const collectA = async () => {
    for (const d of await derivations(page)) seenA.set(d.address.toLowerCase(), d)
  }
  await collectA()
  while (seenA.size < NONCES_A) {
    await navigateTo(page, "Home")
    await navigateTo(page, "Deposit")
    await waitForDepositAddress(page)
    await waitForDepositPool(page, SIPA_POOL_TARGET)
    await collectA()
  }
  const derivedA = [...seenA.values()]
  const counterA = await nonceCounter(page)
  expect(counterA).not.toBeNull()
  expect(derivedA.length).toBeGreaterThanOrEqual(NONCES_A)
  // Every nonce A took sits below its counter.
  for (const d of derivedA) expect(d.nonce).toBeLessThan(counterA!.next)
  console.log(
    `[device A] next nonce ${counterA!.next}, nonces ${derivedA
      .map((d) => d.nonce)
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

  // Open the address sheet straight away, while B's background refill is most likely mid-proof: a
  // user flow waits that proof out instead of dying on the proving single-flight.
  await navigateTo(page, "Deposit")
  await openDepositSheet(page, 300_000)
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
    .toBeGreaterThanOrEqual(NONCES_A)

  const derivedB = await derivations(page)
  const counterB = await nonceCounter(page)
  expect(counterB).not.toBeNull()
  console.log(
    `[device B] next nonce ${counterB!.next}, nonces ${derivedB
      .map((d) => d.nonce)
      .sort((a, b) => a - b)
      .join(",")}`,
  )

  // The floor is what A BROADCAST, not what it derived: a nonce past the last one whose publish landed
  // has no note on chain and is free for any device to take.
  const publishedA = new Set(derivedA.filter((d) => d.published).map((d) => d.nonce))
  const addressesA = new Set(derivedA.map((d) => d.address.toLowerCase()))
  expect(publishedA.size).toBeGreaterThanOrEqual(NONCES_A)
  // No burnt nonce: every nonce A's counter handed out was broadcast.
  expect([...publishedA].sort((a, b) => a - b)).toEqual([...Array(counterA!.next).keys()])
  expect(derivedB.length).toBeGreaterThan(0)
  for (const d of derivedB) {
    expect(addressesA.has(d.address.toLowerCase())).toBe(false)
    expect(publishedA.has(d.nonce)).toBe(false)
  }
})
