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
import { onboard } from "../support/onboarding"
import {
  depositRecords,
  navigateTo,
  openDepositSheet,
  SIPA_POOL_TARGET,
  waitForDepositAddress,
  waitForDepositPool,
  homeScreen,
} from "../support/wallet"

const SLOTS_A = 3

const MAX_NONCE = 1_000_000
const slotOf = (nonce: number) => MAX_NONCE - 1 - nonce

interface Derivation {
  address: string
  day: number
  nonce: number
  published: boolean
}

async function derivations(page: import("@playwright/test").Page): Promise<Derivation[]> {
  return (await depositRecords(page)).flatMap((r) =>
    r.slot
      ? [{ address: r.sipaAddress, ...r.slot, published: r.broadcast?.state === "landed" }]
      : [],
  )
}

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

  await waitForDepositPool(page, SIPA_POOL_TARGET)
  const seenA = new Map<string, Derivation>()
  const collectA = async () => {
    for (const d of await derivations(page)) seenA.set(d.address.toLowerCase(), d)
  }
  await collectA()
  while (seenA.size < SLOTS_A) {
    await navigateTo(page, "Home")
    await navigateTo(page, "Deposit")
    await waitForDepositAddress(page)
    await waitForDepositPool(page, SIPA_POOL_TARGET)
    await collectA()
  }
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
  test.skip(
    derivedA.some((d) => d.day !== counterA!.day),
    "the chain day changed while device A derived",
  )
  expect(derivedA.length).toBeGreaterThanOrEqual(SLOTS_A)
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

  await mineBlocks(2)

  await wipeBrowserData(context, page)
  forwardBrowserProblems(page, "device B")
  await page.goto("/")
  await expect(page.getByTestId("create-wallet")).toBeVisible({ timeout: 180_000 })
  await page.goto("/enter")
  await continueSignIn(page, 180_000)
  await afterOnePrompt(page, homeScreen(page), 180_000)

  await navigateTo(page, "Deposit")
  await openDepositSheet(page, 300_000)
  await expect(page.getByRole("alertdialog")).toHaveCount(0)

  await waitForDepositPool(page, 1)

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

  const publishedA = new Set(derivedA.filter((d) => d.published).map((d) => slotOf(d.nonce)))
  const addressesA = new Set(derivedA.map((d) => d.address.toLowerCase()))
  expect(publishedA.size).toBeGreaterThanOrEqual(SLOTS_A)
  expect([...publishedA].sort((a, b) => a - b)).toEqual([...Array(counterA!.next).keys()])
  expect(derivedB.length).toBeGreaterThan(0)
  for (const d of derivedB) {
    expect(addressesA.has(d.address.toLowerCase())).toBe(false)
    expect(publishedA.has(slotOf(d.nonce))).toBe(false)
  }
})
