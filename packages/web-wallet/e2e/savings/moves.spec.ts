import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "@playwright/test"
import type { Page } from "@playwright/test"
import { pacedMiner } from "../support/chain"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { onboard } from "../support/onboarding"
import { claimedMoves, listedVaults, storedMoves, sendMove, SURFACES } from "../support/savings"
import type { Direction, MoveSurface } from "../support/savings"
import { depositIntoWallet, navigateTo } from "../support/wallet"

/**
 * For each kind of holding, the sheet's selector moves funds into two holdings and back out of
 * each, every move landing in the holding it names: yield holdings on Savings, spot on Invest. The
 * second vault is `E2E_SAVINGS_VAULT` (a mainnet fork names a real vault), or else the selector's
 * second option. A sandbox without two spot holdings (no fork) skips the Invest run.
 */
const DEPOSIT_TOKENS = 40n
const CLAIM_TIMEOUT_MS = 900_000

for (const kind of ["yield", "spot"] as const) {
  const surface = SURFACES[kind]
  test(`${surface.tab}: moves into two holdings and back out of each`, async ({
    context,
    page,
  }) => {
    test.setTimeout(3_600_000)
    await addVirtualAuthenticator(context, page)
    forwardBrowserProblems(page)

    await onboard(page, suiteHandle(kind === "yield" ? "sm" : "im"), FLOW_TIMEOUT)
    await depositIntoWallet(page, DEPOSIT_TOKENS)
    const tab = page.getByRole("navigation").getByRole("button", { name: surface.tab, exact: true })
    test.skip(kind === "spot" && !(await tab.isVisible()), "the profile lists no spot holding")
    await navigateTo(page, surface.tab)

    const listed = await listedVaults(page, "in", surface)
    test.skip(kind === "spot" && listed.length < 2, "the profile lists fewer than two tokens")
    const second = (kind === "yield" && process.env.E2E_SAVINGS_VAULT) || listed[1]
    expect(listed.length, "the selector lists fewer than two holdings").toBeGreaterThan(1)
    expect(listed, `the selector does not list ${second}`).toContain(second)
    const first = listed[0]
    console.log(`--- listed: ${listed.join(", ")}; moving through ${first} and ${second}`)

    for (const vault of [first, second]) await moved(page, "in", "10", vault, surface)
    await expect(
      page.getByRole("list", { name: surface.holdings }).getByRole("listitem"),
    ).toHaveCount(kind === "yield" ? 2 : listed.length, { timeout: 120_000 })
    expect(await listedVaults(page, "out", surface)).toEqual(
      expect.arrayContaining([first, second]),
    )
    for (const vault of [first, second]) await moved(page, "out", "4", vault, surface)

    const moves = await storedMoves(page)
    expect(moves.filter((m) => m.phase !== "claimed")).toEqual([])
    for (const direction of ["in", "out"] as const)
      expect(
        new Set(moves.filter((m) => m.direction === direction).map((m) => m.featureId)).size,
      ).toBe(2)
  })
}

/** Sends a move through `vault` and waits for its deposit to be claimed. */
async function moved(
  page: Page,
  direction: Direction,
  typed: string,
  vault: string,
  surface: MoveSurface,
) {
  const before = (await claimedMoves(page, direction)).length
  const start = Date.now()
  expect(await sendMove(page, direction, typed, vault, surface)).toBe(vault)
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
