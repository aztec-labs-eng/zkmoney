import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import type { Browser } from "@playwright/test"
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
 * Manual QA on the sandbox stack: one account sends a two-share red envelope from its balance, and two more accounts
 * open its short link, each getting a random share. Each share settles against a live drand evmnet round, so this run
 * needs the internet and is not a CI spec. Everything else is the real chain: OxideToken notes, ClaimFPC-sponsored
 * batches, a one-time claim address per claim, the in-browser settle proof, and each share reaching its opener's
 * balance. The sender cannot open its own envelope, so the whole total reaches the two openers.
 */
const FUND = 20n
const TOTAL = 3
const DRAND = /^https:\/\/api\.drand\.sh\//

async function letDrandThrough(page: Page) {
  await page.context().route(DRAND, (route) => route.continue())
}

async function newPlayer(browser: Browser, handle: string, who: string): Promise<Page> {
  const context = await browser.newContext()
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const page = await context.newPage()
  forwardBrowserProblems(page, who)
  await addVirtualAuthenticator(context, page)
  await letDrandThrough(page)
  await onboard(page, handle, FLOW_TIMEOUT)
  // Wait for the registration deposit residual to credit before snapshotting the starting balance.
  await pollBalance(page).toBeGreaterThan(0)
  await expect(page.getByText("Crediting", { exact: true }).filter({ visible: true })).toHaveCount(
    0,
    { timeout: 300_000 },
  )
  console.log(`[envelope-qa] ${who} onboarded (balance $${await walletBalance(page)})`)
  return page
}

/** Opens the envelope at `link` and waits for the reveal; returns the share in dollars. */
async function openEnvelope(page: Page, link: string, who: string): Promise<number> {
  await page.goto(new URL(link).pathname + new URL(link).hash)
  await page.getByTestId("envelope-open").click({ timeout: 300_000 })
  console.log(`[envelope-qa] ${who} claimed`)
  const title = page.getByTestId("envelope-title")
  await expect(title).toHaveText(/^You got \$/, { timeout: FLOW_TIMEOUT })
  const share = Number(/\$([\d.,]+)/.exec(await title.innerText())?.[1]?.replace(/,/g, ""))
  console.log(`[envelope-qa] ${who} got $${share}`)
  return share
}

test("red envelope: send one, two people open it, every cent reaches them", async ({
  browser,
  context,
  page,
}) => {
  test.setTimeout(5 * FLOW_TIMEOUT)
  const handle = suiteHandle("env")
  forwardBrowserProblems(page, "sender")
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await letDrandThrough(page)
  await onboard(page, handle, FLOW_TIMEOUT)
  await depositIntoWallet(page, FUND)
  const senderStart = await walletBalance(page)
  console.log(`[envelope-qa] sender funded with $${senderStart}`)

  await navigateTo(page, "Games")
  await page.getByTestId("envelopes-start").click()
  await page.getByLabel("Total", { exact: true }).fill(String(TOTAL))
  await page.getByLabel("Shares", { exact: true }).fill("2")
  await page.getByLabel("Message (optional)", { exact: true }).fill("恭喜发财 🧧")
  await page.getByRole("button", { name: "Fund envelope", exact: true }).click()
  await page.getByRole("button", { name: /^Fund envelope with/ }).click()
  await raceErrorModal(page, "Your red envelope is ready")
  await page.getByRole("button", { name: "Copy link", exact: true }).last().click()
  const link = await page.evaluate(() => navigator.clipboard.readText())
  expect(link).toMatch(/\/link#[A-Za-z0-9_-]+$/)
  console.log(`[envelope-qa] envelope sent: ${link}`)

  const first = await newPlayer(browser, `${handle}a`, "opener-a")
  const firstStart = await walletBalance(first)
  const firstShare = await openEnvelope(first, link, "opener-a")
  expect(firstShare).toBeGreaterThanOrEqual(0.01)
  expect(firstShare).toBeLessThanOrEqual(TOTAL - 0.01)

  const second = await newPlayer(browser, `${handle}b`, "opener-b")
  const secondStart = await walletBalance(second)
  const secondShare = await openEnvelope(second, link, "opener-b")
  expect(firstShare + secondShare).toBeCloseTo(TOTAL, 2)

  await page.goto(new URL(link).pathname + new URL(link).hash)
  await expect(page.getByTestId("envelope-group")).toContainText("2 of 2 opened", {
    timeout: 120_000,
  })
  console.log("[envelope-qa] sender sees both shares")

  await first.goto("/")
  await pollBalance(first, FLOW_TIMEOUT).toBeCloseTo(firstStart + firstShare, 2)
  await second.goto("/")
  await pollBalance(second, FLOW_TIMEOUT).toBeCloseTo(secondStart + secondShare, 2)
  await page.goto("/")
  await pollBalance(page).toBeCloseTo(senderStart - TOTAL, 2)
  console.log("[envelope-qa] every cent reached its opener")
})
