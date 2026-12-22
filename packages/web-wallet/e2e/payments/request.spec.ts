import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { onboard } from "../support/onboarding"
import { navigateTo, SIPA_POOL_TARGET, waitForDepositPool } from "../support/wallet"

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

  await waitForDepositPool(page, SIPA_POOL_TARGET)

  await navigateTo(page, "Requests")
  await page.getByRole("button", { name: "New request" }).click()
  await page.getByLabel("Amount", { exact: true }).fill(REQUEST_AMOUNT)
  await page.getByLabel("Note", { exact: true }).fill(REQUEST_NOTE)
  await page.getByRole("button", { name: "Fill the screen with your code" }).click()
  await expect(page.getByText(`$${REQUEST_AMOUNT}.00`, { exact: true })).toBeVisible({
    timeout: 60_000,
  })
  await page.getByRole("button", { name: "Close full screen" }).click()

  await page.getByRole("button", { name: "Copy link" }).click()
  const url = await page.evaluate(() => navigator.clipboard.readText())
  expect(url).toContain("#")

  const visitorContext = await browser.newContext({ baseURL })
  const visitor = await visitorContext.newPage()
  forwardBrowserProblems(visitor, "visitor")
  const minted = new URL(url)
  await visitor.goto(`${minted.pathname}${minted.hash}`)

  await expect(visitor.getByText(`Pay @${tag}`)).toBeVisible({ timeout: 60_000 })
  await expect(visitor.getByText(`$${REQUEST_AMOUNT}.00`, { exact: true })).toBeVisible()
  await expect(visitor.getByText(REQUEST_NOTE)).toBeVisible()

  await expect(visitor.getByRole("button", { name: /Pay with zk.money/ })).toBeEnabled()
  const external = visitor.getByTestId("request-pay-with-wallet")
  await expect(external).toBeEnabled({ timeout: 120_000 })
  await expect(external).toContainText("This payment will be public on the blockchain")

  await visitor.getByRole("button", { name: /Pay with zk.money/ }).click()
  await visitor.getByRole("button", { name: "Create account", exact: true }).click()
  await expect(visitor.getByLabel("Your tag")).toBeVisible({ timeout: 180_000 })

  await visitor.goto("/request#not-a-real-packet")
  await expect(visitor.getByText("This request link couldn't be read.")).toBeVisible({
    timeout: 30_000,
  })
})
