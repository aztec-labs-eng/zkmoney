import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import type { BrowserContext } from "@playwright/test"
import { expect, test, type Page } from "../support/test"
import {
  addVirtualAuthenticator,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  raceErrorModal,
} from "../support/browser"
import { mineBlocks, warpChainBy } from "../support/chain"
import { onboard } from "../support/onboarding"
import { depositIntoWallet, navigateTo, pollBalance, walletBalance } from "../support/wallet"

/**
 * Manual QA on the sandbox stack: one account opens a hot potato from its balance and shares its short link, a second
 * grabs it, the first grabs it back, and the second's late grab is held at the node while chain time jumps past the
 * deadline, so its include-by must refuse it. Once the timer runs out the holder settles and the winnings reach its
 * main balance. Everything is the real chain: OxideToken notes, ClaimFPC-sponsored batches, a DoublerBet account per
 * grab, and the block-timestamp deadline proven from the nullifier tree.
 */
const FUND = 60n
const PLAYER_FUND = 30n
/** Default 10-minute timer: leaves headroom while proving in the sandbox, then warps past it. */
const TIMER_MIN = "10"

const linkPath = (link: string) => new URL(link).pathname + new URL(link).hash

/** Waits for `page`'s screen to say this wallet holds the potato, mining only once the grab is sent. */
async function holding(page: Page) {
  let sent = false
  const onResponse = (res: { request(): { postData(): string | null } }) => {
    if (/"method":"\w*sendTx"/.test(res.request().postData() ?? "")) sent = true
  }
  page.on("response", onResponse)
  try {
    await expect
      .poll(
        async () => {
          const err = page.getByTestId("hot-potato-error")
          if (await err.isVisible()) throw new Error(`grab failed: ${await err.textContent()}`)
          const status = await page.getByTestId("hot-potato-status").textContent()
          if (status && /You're holding it/.test(status)) return status
          if (sent) {
            sent = false
            await mineBlocks(1)
          }
          return status ?? ""
        },
        { timeout: FLOW_TIMEOUT, intervals: [3_000] },
      )
      .toMatch(/You're holding it/)
  } finally {
    page.off("response", onResponse)
  }
}

/**
 * Holds every tx the context sends until chain time has jumped `seconds`, then lets them through: a grab proven before
 * the jump reaches the node after its include-by.
 */
async function sendAfterWarp(
  context: BrowserContext,
  seconds: number,
): Promise<() => Promise<void>> {
  let warped: Promise<void> | undefined
  const every = () => true
  await context.route(every, async (route) => {
    if (!/"method":"\w*sendTx"/.test(route.request().postData() ?? "")) return route.continue()
    console.log("[hot-potato-qa] holding a sendTx; warping chain time")
    warped ??= warpChainBy(seconds)
    await warped
    return route.continue()
  })
  return () => context.unroute(every)
}

test("hot potato: open, grab, grab back, a late grab refused, settle and collect", async ({
  browser,
  context,
  page,
}) => {
  test.setTimeout(4 * FLOW_TIMEOUT)
  const handle = suiteHandle("hpt")
  forwardBrowserProblems(page, "opener")
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await onboard(page, handle, FLOW_TIMEOUT)
  await depositIntoWallet(page, FUND)
  console.log("[hot-potato-qa] opener funded")

  await navigateTo(page, "Games")
  await page.getByTestId("games-start-hot-potato").click()
  await page.getByLabel("Timer", { exact: true }).fill(TIMER_MIN)
  await page.getByTestId("hot-potato-new-open").click()
  await page.getByTestId("hot-potato-open").click()
  await raceErrorModal(page, "Your hot potato is live")
  await page.getByRole("button", { name: "Copy link", exact: true }).last().click()
  const link = await page.evaluate(() => navigator.clipboard.readText())
  expect(link).toMatch(/\/link#[A-Za-z0-9_-]+$/)
  console.log(`[hot-potato-qa] game opened: ${link}`)

  const playerContext = await browser.newContext()
  const player = await playerContext.newPage()
  forwardBrowserProblems(player, "player")
  await addVirtualAuthenticator(playerContext, player)
  await onboard(player, `${handle}p`, FLOW_TIMEOUT)
  await depositIntoWallet(player, PLAYER_FUND)
  console.log("[hot-potato-qa] player funded")

  await player.goto(linkPath(link))
  await expect(player.getByTestId("hot-potato-pot")).toHaveText("$10", { timeout: 300_000 })
  await player.getByTestId("hot-potato-grab").click()
  await holding(player)
  console.log("[hot-potato-qa] player holds it")

  await page.goto(linkPath(link))
  await expect(page.getByTestId("hot-potato-price")).toHaveText("$1.50", { timeout: 300_000 })
  await page.getByTestId("hot-potato-grab").click()
  await holding(page)
  const openerBefore = await page.getByTestId("hot-potato-pot").textContent()
  console.log(`[hot-potato-qa] opener holds it; pot ${openerBefore}`)

  // The player's grab proves against a block before the deadline, then reaches the node after chain time passed it.
  await expect(player.getByTestId("hot-potato-price")).toHaveText("$2.25", { timeout: 120_000 })
  const release = await sendAfterWarp(playerContext, 700)
  await player.getByTestId("hot-potato-grab").click()
  await expect(player.getByTestId("hot-potato-error")).toBeVisible({ timeout: FLOW_TIMEOUT })
  console.log(
    `[hot-potato-qa] late grab refused: ${await player
      .getByTestId("hot-potato-error")
      .textContent()}`,
  )
  await release()
  await mineBlocks(1)
  await player.reload()
  await expect(player.getByTestId("hot-potato-price")).toHaveText("$2.25", { timeout: 300_000 })
  await expect(player.getByTestId("hot-potato-pot")).toHaveText(openerBefore ?? "", {
    timeout: 60_000,
  })
  console.log("[hot-potato-qa] the game did not move")

  // Chain time is past the deadline after the warp: settle shows as soon as the screen reads the latest block.
  await page.reload()
  const settle = page.getByTestId("hot-potato-settle")
  await expect
    .poll(
      async () => {
        if (await settle.isVisible()) return true
        await mineBlocks(1)
        return settle.isVisible()
      },
      { timeout: 180_000, intervals: [5_000] },
    )
    .toBe(true)
  await page.goto("/")
  const before = await walletBalance(page)
  await page.goto(linkPath(link))
  await page.getByTestId("hot-potato-settle").click()
  await expect(page.getByTestId("hot-potato-status")).toHaveText(/You won/, {
    timeout: FLOW_TIMEOUT,
  })
  console.log("[hot-potato-qa] settled")
  await page.goto("/")
  await pollBalance(page, FLOW_TIMEOUT).toBeGreaterThan(before)
  console.log(`[hot-potato-qa] winnings home: ${await walletBalance(page)}`)
})
