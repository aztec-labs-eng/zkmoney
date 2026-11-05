import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "@playwright/test"
import { pacedMiner } from "../support/chain"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { onboard } from "../support/onboarding"
import {
  claimedMoves,
  listedVaults,
  positionMoves,
  sendMove,
  type Direction,
} from "../support/savings"
import { depositIntoWallet, navigateTo } from "../support/wallet"

/**
 * The sheet's selector moves funds into two positions and back out of each, every move landing in
 * the position it names. The second position is `E2E_SAVINGS_VAULT` (a mainnet fork names a real
 * vault), or else the selector's second option.
 */
const DEPOSIT_TOKENS = 40n
const CLAIM_TIMEOUT_MS = 900_000

test("savings: moves into two positions and back out of each", async ({ context, page }) => {
  test.setTimeout(3_600_000)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await onboard(page, suiteHandle("sm"), FLOW_TIMEOUT)
  await depositIntoWallet(page, DEPOSIT_TOKENS)
  await navigateTo(page, "Savings")

  const listed = await listedVaults(page, "in")
  const second = process.env.E2E_SAVINGS_VAULT ?? listed[1]
  expect(listed.length, "the selector lists fewer than two positions").toBeGreaterThan(1)
  expect(listed, `the selector does not list ${second}`).toContain(second)
  const first = listed[0]
  console.log(`--- listed: ${listed.join(", ")}; moving through ${first} and ${second}`)

  for (const vault of [first, second]) await moved(page, "in", "10", vault)
  await expect(
    page.getByRole("list", { name: "Savings by position" }).getByRole("listitem"),
  ).toHaveCount(2, { timeout: 120_000 })
  expect(await listedVaults(page, "out")).toEqual(expect.arrayContaining([first, second]))
  for (const vault of [first, second]) await moved(page, "out", "4", vault)

  const moves = await positionMoves(page)
  expect(moves.filter((m) => m.phase !== "claimed")).toEqual([])
  for (const direction of ["in", "out"] as const)
    expect(
      new Set(moves.filter((m) => m.direction === direction).map((m) => m.featureId)).size,
    ).toBe(2)
})

/** Sends a move through `vault` and waits for its deposit to be claimed. */
async function moved(page: Page, direction: Direction, typed: string, vault: string) {
  const before = (await claimedMoves(page, direction)).length
  const start = Date.now()
  expect(await sendMove(page, direction, typed, vault)).toBe(vault)
  const mine = pacedMiner()
  while ((await claimedMoves(page, direction)).length <= before) {
    if (Date.now() - start > CLAIM_TIMEOUT_MS)
      throw new Error(`the move through ${vault} never claimed`)
    await mine()
    await page.waitForTimeout(2_000)
  }
  console.log(
    `--- move ${direction} ${typed} via ${vault}: claimed after ${Math.round(
      (Date.now() - start) / 1000,
    )}s`,
  )
}
