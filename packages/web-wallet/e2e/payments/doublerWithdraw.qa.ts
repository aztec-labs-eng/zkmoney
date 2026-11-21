import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "../support/test"
import {
  addVirtualAuthenticator,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  raceErrorModal,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import { depositIntoWallet, navigateTo, pollBalance, walletBalance } from "../support/wallet"

/**
 * Manual QA on the sandbox stack: the creator opens a game of each kind and withdraws part of each treasury from the
 * game's page, and the balance shows it. No flip runs, so the sandbox's chain clock does not matter.
 */
async function openGame(page: Page, kind: "Maybe Doubler" | "Double or nothing", treasury: string) {
  await navigateTo(page, "Games")
  await page.getByText("Start a game", { exact: true }).click()
  await page.getByText(kind, { exact: true }).click()
  await page.getByLabel("Treasury", { exact: true }).fill(treasury)
  await page.getByRole("button", { name: "Open game", exact: true }).click()
  await page.getByRole("button", { name: /^Open game for/ }).click()
  await raceErrorModal(page, "Your game is open")
  await page.getByRole("button", { name: "Copy link", exact: true }).last().click()
  const link = await page.evaluate(() => navigator.clipboard.readText())
  expect(link).toMatch(/\/link#[A-Za-z0-9_-]+$/)
  console.log(`[withdraw-qa] ${kind} opened: ${link}`)
  await page.getByRole("dialog", { name: "Your game is open" }).getByRole("button", { name: "Close" }).click()
  return link
}

async function withdrawTreasury(page: Page, link: string, amount: string, left: string) {
  const url = new URL(link)
  await page.goto(url.pathname + url.hash)
  await expect(page.getByTestId("doubler-treasury")).toBeVisible({ timeout: 300_000 })
  await page.getByTestId("doubler-withdraw").click()
  await page.getByLabel("Amount", { exact: true }).fill(amount)
  await page.getByTestId("doubler-withdraw-confirm").click()
  await expect(page.getByTestId("doubler-treasury")).toContainText(left, { timeout: FLOW_TIMEOUT })
  // A game's page is the link frame, with no app navigation.
  await page.goto("/")
}

test("doubler: withdraw part of each game's treasury", async ({ context, page }) => {
  test.setTimeout(3 * FLOW_TIMEOUT)
  forwardBrowserProblems(page, "creator")
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await onboard(page, suiteHandle("dbw"), FLOW_TIMEOUT)
  await depositIntoWallet(page, 150n)
  const funded = await walletBalance(page)
  console.log(`[withdraw-qa] creator funded: ${funded}`)

  const pot = await openGame(page, "Maybe Doubler", "100")
  const classic = await openGame(page, "Double or nothing", "30")
  // Both treasuries leave the balance once their opening batches land.
  await navigateTo(page, "Home")
  await pollBalance(page, FLOW_TIMEOUT).toBeCloseTo(funded - 130, 0)
  console.log("[withdraw-qa] both games opened")

  await withdrawTreasury(page, pot, "40", "$50")
  await pollBalance(page, FLOW_TIMEOUT).toBeCloseTo(funded - 90, 0)
  console.log("[withdraw-qa] Maybe Doubler treasury withdrawal landed")

  await withdrawTreasury(page, classic, "12", "$8")
  await pollBalance(page, FLOW_TIMEOUT).toBeCloseTo(funded - 78, 0)
  console.log("[withdraw-qa] Double or nothing treasury withdrawal landed")
})
