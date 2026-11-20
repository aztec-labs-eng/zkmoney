import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "../support/test"
import {
  addVirtualAuthenticator,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  raceErrorModal,
} from "../support/browser"
import { fundWalletBalance } from "../support/l1"
import { onboard } from "../support/onboarding"
import { navigateTo, pollBalance, walletBalance } from "../support/wallet"

/**
 * Manual QA on the sandbox stack: one account opens a doubler game from its balance, a second opens the game's short
 * link and flips. The flip settles against a live drand evmnet round, so this run needs the internet and is not a
 * CI spec. Everything else is the real chain: OxideToken notes, ClaimFPC-sponsored batches, a DoublerBet account per
 * bet, the in-browser settle proof, and the sweep back to the player's main account on a win.
 */
const FUND = 2000n * 10n ** 18n
const PLAYER_FUND = 100n * 10n ** 18n
const DRAND = /^https:\/\/api\.drand\.sh\//

async function letDrandThrough(page: Page) {
  await page.context().route(DRAND, (route) => route.continue())
}

test("doubler: open a game, flip it, settle and sweep", async ({ browser, context, page }) => {
  test.setTimeout(3 * FLOW_TIMEOUT)
  const handle = suiteHandle("dbl")
  forwardBrowserProblems(page, "creator")
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const creator = await onboard(page, handle, FLOW_TIMEOUT)

  const playerContext = await browser.newContext()
  await playerContext.grantPermissions(["clipboard-read", "clipboard-write"])
  const player = await playerContext.newPage()
  forwardBrowserProblems(player, "player")
  await addVirtualAuthenticator(playerContext, player)
  await letDrandThrough(player)
  const playerAddress = await onboard(player, `${handle}p`, FLOW_TIMEOUT)

  await fundWalletBalance(page, creator, FUND)
  await fundWalletBalance(player, playerAddress, PLAYER_FUND)

  await pollBalance(page).toBeGreaterThan(1000)
  await navigateTo(page, "Send")
  await page.getByText("Start a double-or-nothing game").click()
  await page.getByRole("button", { name: "Open game", exact: true }).click()
  await page.getByRole("button", { name: /^Open game for/ }).click()
  await raceErrorModal(page, "Your game is open")
  await page.getByRole("button", { name: "Copy link" }).click()
  const link = await page.evaluate(() => navigator.clipboard.readText())
  expect(link).toMatch(/\/link#[A-Za-z0-9_-]+$/)

  await pollBalance(player).toBeGreaterThan(0)
  const start = await walletBalance(player)
  await player.goto(new URL(link).pathname + new URL(link).hash)
  await expect(player.getByTestId("doubler-pot")).toHaveText(/\$10/, { timeout: 300_000 })
  await player.getByRole("button", { name: /^Play / }).click()
  await player.getByTestId("doubler-heads").click()
  await player.getByRole("button", { name: /^Flip heads for/ }).click()

  const verdict = player.getByTestId("doubler-verdict")
  await expect(verdict).toBeVisible({ timeout: FLOW_TIMEOUT })
  const won = /won/i.test((await verdict.textContent()) ?? "")
  test.info().annotations.push({ type: "verdict", description: won ? "won" : "lost" })

  // A win pays the bet account and the wallet sweeps it home; a loss leaves the stake in the pot.
  await player.goto("/")
  if (won) await pollBalance(player, FLOW_TIMEOUT).toBeGreaterThan(start)
  else await pollBalance(player).toBeCloseTo(start - 10, 0)
})
