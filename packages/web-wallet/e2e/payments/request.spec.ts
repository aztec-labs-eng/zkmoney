import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { onboard } from "../support/onboarding"
import { navigateTo, SIPA_POOL_TARGET, waitForDepositPool } from "../support/wallet"

/**
 * Payment-request links: minted by a wallet, read by a browser that has never seen one.
 *
 * The request lives entirely in the link fragment — there is no server to ask — so the payer's
 * surface has to decode it, validate it against the network it was minted for, and resolve the
 * requester's SIPA before it can offer a way to pay. That resolution is the part worth an e2e; the
 * link is minted through the real Receive code so the fragment under test is one the app produced.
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

  // The code takes a pooled address, so it shows with no proof once the pool is full.
  await waitForDepositPool(page, SIPA_POOL_TARGET)

  // Requests leads to the code; the amount and note are typed on it.
  await navigateTo(page, "Requests")
  await page.getByRole("button", { name: "New request" }).click()
  await page.getByLabel("Amount", { exact: true }).fill(REQUEST_AMOUNT)
  await page.getByLabel("Note", { exact: true }).fill(REQUEST_NOTE)
  // The full-screen card quotes the amount once the code holds it.
  await page.getByRole("button", { name: "Fill the screen with your code" }).click()
  await expect(page.getByText(`$${REQUEST_AMOUNT}.00`, { exact: true })).toBeVisible({
    timeout: 60_000,
  })
  await page.getByRole("button", { name: "Close full screen" }).click()

  // The QR's long link, handed to a browser with nothing in it. Copy hands out a published link
  // instead, which request-short.spec.ts pays.
  const url = await page.locator("svg[data-uri*='#']").first().getAttribute("data-uri")
  expect(new URL(url!).pathname).toMatch(/^\/pay\/[^/]+$/)
  expect(new URL(url!).hash.length).toBeGreaterThan(1)

  const visitorContext = await browser.newContext({ baseURL })
  const visitor = await visitorContext.newPage()
  forwardBrowserProblems(visitor, "visitor")
  // A localhost build mints on the network's canonical host; read the same link on this build.
  const minted = new URL(url!)
  await visitor.goto(`${minted.pathname}${minted.hash}`)

  // The ask decodes from the fragment alone, before any network work.
  await expect(visitor.getByText(`Pay @${tag}`)).toBeVisible({ timeout: 60_000 })
  // Exact: the ask alone quotes the amount; the wallet button names only its fee.
  await expect(visitor.getByText(`$${REQUEST_AMOUNT}.00`, { exact: true })).toBeVisible()
  await expect(visitor.getByText(REQUEST_NOTE)).toBeVisible()

  // Both ways to pay are offered, and the external one only arms once the payee address resolves —
  // an unresolved requester must never leave a live button that sends money nowhere.
  await expect(visitor.getByRole("button", { name: /Pay with zk.money/ })).toBeEnabled()
  const external = visitor.getByTestId("request-pay-with-wallet")
  await expect(external).toBeEnabled({ timeout: 120_000 })
  await expect(external).toContainText("This payment will be public on the blockchain")

  // Paying with zk.money wants the wallet: Create account's signup sits behind the boot and shows
  // only once the PXE is up.
  await visitor.getByRole("button", { name: /Pay with zk.money/ }).click()
  await visitor.getByRole("button", { name: "Create account", exact: true }).click()
  await expect(visitor.getByLabel("Your tag")).toBeVisible({ timeout: 180_000 })

  // A link that is not a link says so instead of rendering an empty ask.
  await visitor.goto("/request#not-a-real-packet")
  await expect(visitor.getByText("This request link couldn't be read.")).toBeVisible({
    timeout: 30_000,
  })
})
