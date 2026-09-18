import { suiteHandle } from "../../../../scripts/e2e/suite-client"
import { expect, test } from "@playwright/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { onboard } from "../support/onboarding"
import { navigateTo, SIPA_POOL_TARGET, waitForDepositPool } from "../support/wallet"

/**
 * Payment-request links: minted by a wallet, read by a browser that has never seen one.
 *
 * The request lives entirely in the link fragment — there is no server to ask — so the payer's
 * surface has to decode it, validate it against the network it was minted for, and resolve the
 * requester's SIPA before it can offer a way to pay. That resolution is the part worth an e2e; the
 * link is minted through the real Receive flow so the fragment under test is one the app produced.
 */
const REQUEST_AMOUNT = "25"
const REQUEST_NOTE = "e2e split the bill"

test("request link: minted from Receive, read by a browser with no account", async ({
  browser,
  baseURL,
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])

  const tag = suiteHandle("rq")
  await onboard(page, tag, FLOW_TIMEOUT)

  // Minting derives and publishes a FRESH SIPA for the payee rather than drawing on the pool, so
  // it must not race the background refill's own publish — two sponsored txs from one account
  // collide on a nullifier the mempool will not replace at a zero fee. A full pool is the
  // observable moment the refill loop has exited.
  await waitForDepositPool(page, SIPA_POOL_TARGET)

  // Mint: amount + note → review → create. The CTA sits on "Deriving your payment address" until
  // the broadcast lands.
  await navigateTo(page, "Receive")
  await page.getByRole("button", { name: /Request via paylink/ }).click()
  await page.getByLabel("Amount", { exact: true }).fill(REQUEST_AMOUNT)
  await page.getByLabel("Add note (optional)").fill(REQUEST_NOTE)
  await page.getByRole("button", { name: "Request money" }).click()
  const create = page.getByRole("button", { name: "Create paylink" })
  await expect(create).toBeEnabled({ timeout: 120_000 })
  await create.click()

  // The share sheet is the created link: copy it and hand it to a browser with nothing in it. The
  // sheet offers two controls named "Copy link" — the URL chip and the CTA; the chip is the one
  // that also shows the link, so it is what the assertion names.
  const copyLink = page.getByLabel("Copy link")
  await expect(copyLink).toBeVisible({ timeout: 180_000 })
  await copyLink.click()
  const url = await page.evaluate(() => navigator.clipboard.readText())
  expect(url).toContain("/request#")

  const visitorContext = await browser.newContext({ baseURL })
  const visitor = await visitorContext.newPage()
  forwardBrowserProblems(visitor, "visitor")
  await visitor.goto(url)

  // The ask decodes from the fragment alone, before any network work.
  await expect(visitor.getByText("Someone requested")).toBeVisible({ timeout: 60_000 })
  // Exact: the external-wallet button also quotes the amount (with fee) once the payee resolves.
  await expect(visitor.getByText(`$${REQUEST_AMOUNT}.00`, { exact: true })).toBeVisible()
  await expect(visitor.getByText(REQUEST_NOTE)).toBeVisible()

  // Both ways to pay are offered, and the external one only arms once the payee address resolves —
  // an unresolved requester must never leave a live button that sends money nowhere.
  await expect(visitor.getByRole("button", { name: /Pay with zk.money/ })).toBeEnabled()
  const external = visitor.getByRole("button", { name: /Pay with an external wallet/ })
  await expect(external).toBeEnabled({ timeout: 120_000 })
  await expect(external).toContainText("Public onchain payment")

  // A link that is not a link says so instead of rendering an empty ask.
  await visitor.goto("/request#not-a-real-packet")
  await expect(visitor.getByText("This payment-request link could not be read.")).toBeVisible({
    timeout: 30_000,
  })
})
