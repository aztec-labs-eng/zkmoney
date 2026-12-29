import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import type { Browser, Locator } from "@playwright/test"
import { expect, test, type Page } from "../support/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { mineBlocks } from "../support/chain"
import { onboard } from "../support/onboarding"
import { depositIntoWallet } from "../support/wallet"

/**
 * Asking a person for funds, between two wallets in two browser profiles. Every message is an
 * encrypted post on Aztec: `support/outside.ts` fails the spec when either wallet calls a host it
 * does not list, so no messaging service carries them.
 */
const DEPOSIT_TOKENS = 40n

/** Reads `row` until the other wallet's post is on chain and this wallet's next scan finds it. */
async function appears(row: Locator) {
  await expect
    .poll(
      async () => {
        await mineBlocks(1)
        return row.count()
      },
      { timeout: 300_000, intervals: [3_000] },
    )
    .toBeGreaterThan(0)
}

async function openChat(page: Page, tag: string) {
  await page.getByLabel("Search @tag").fill(tag)
  await page
    .getByRole("region", { name: "Contact search results" })
    .getByText(`@${tag}`, { exact: true })
    .click({ timeout: 60_000 })
  await expect(page.getByTestId("contact-page")).toBeVisible({ timeout: 30_000 })
}

/** Asks the person whose chat is open for `amount`. */
async function ask(page: Page, amount: string, note: string) {
  const chat = page.getByTestId("contact-page")
  await chat.getByRole("button", { name: "Request", exact: true }).click()
  await chat.getByLabel("Request amount").fill(amount)
  await chat.getByLabel("Request note").fill(note)
  await chat.getByRole("button", { name: "Request", exact: true }).click()
  await expect(chat.getByText(note)).toBeVisible({ timeout: 60_000 })
}

/** Opens a split's `link` in a browser that holds nothing else, once Sam's name shows on it. */
async function visit(browser: Browser, link: URL, baseURL: string | undefined) {
  const visitor = await (await browser.newContext({ baseURL })).newPage()
  forwardBrowserProblems(visitor, "visitor")
  await reads(visitor, link, visitor.getByText("Sam", { exact: true }))
  return visitor
}

/** Opens `link` again until the version on chain shows `row`. */
async function reads(visitor: Page, link: URL, row: Locator) {
  await expect
    .poll(
      async () => {
        await mineBlocks(1)
        await visitor.goto(`${link.pathname}${link.hash}`)
        return row.waitFor({ timeout: 15_000 }).then(
          () => true,
          () => false,
        )
      },
      { timeout: 300_000 },
    )
    .toBe(true)
}

/** A wallet with a registered tag, in a browser profile of its own. */
async function person(browser: Browser, baseURL: string | undefined, prefix: string) {
  const context = await browser.newContext({ baseURL })
  const page = await context.newPage()
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, prefix)
  const tag = suiteHandle(prefix)
  await onboard(page, tag, FLOW_TIMEOUT)
  return { page, tag }
}

test("a person is asked, declines one request and pays the other, then gets a share of a split", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(3 * FLOW_TIMEOUT)
  const payer = await person(browser, baseURL, "py")
  const requester = await person(browser, baseURL, "rq")
  await depositIntoWallet(payer.page, DEPOSIT_TOKENS)

  await openChat(requester.page, payer.tag)
  await ask(requester.page, "7", "Taxi home")
  await ask(requester.page, "12", "Dinner")

  // The payer never heard of the requester, so both arrive as first messages.
  await openChat(payer.page, requester.tag)
  const payerChat = payer.page.getByTestId("contact-page")
  await appears(payerChat.getByText("Taxi home"))
  await appears(payerChat.getByText("Dinner"))

  const bubble = (page: Page, note: string) =>
    page.getByTestId("contact-page").locator(".zkm-payment-bubble").filter({ hasText: note })
  await bubble(payer.page, "Taxi home").getByRole("button", { name: "Decline" }).click()
  // The payer's wallet drops a request it declined. The requester reads the decline.
  await expect(bubble(payer.page, "Taxi home")).toHaveCount(0, { timeout: 120_000 })
  await appears(bubble(requester.page, "Taxi home").getByText("Declined"))

  await bubble(payer.page, "Dinner").getByRole("button", { name: "Pay", exact: true }).click()
  await payer.page.getByRole("dialog").getByRole("button", { name: /^Pay/ }).click()
  // A paid request becomes the payment that paid it.
  await appears(bubble(requester.page, "Dinner").getByText(`@${payer.tag} sent you`))

  // A split tells its tagged payer in the transaction that publishes it.
  await requester.page.getByRole("link", { name: "zk.money home" }).click()
  await requester.page.getByRole("button", { name: /^Split a bill/ }).click()
  await requester.page.getByLabel("Bill total").fill("20")
  await requester.page.getByLabel("Note (optional)").fill("Cabin")
  await requester.page.getByLabel("Add a name or @tag").fill(`@${payer.tag}`)
  await requester.page.getByRole("button", { name: "Add", exact: true }).first().click()
  await requester.page.getByRole("button", { name: "Continue" }).click()
  await requester.page.getByRole("button", { name: "Create link" }).click()

  // Paying made the requester a contact, so the share arrives in their chat.
  await openChat(payer.page, requester.tag)
  await appears(bubble(payer.page, "Cabin"))
  await bubble(payer.page, "Cabin").getByRole("button", { name: "Pay", exact: true }).click()
  await payer.page.getByRole("dialog").getByRole("button", { name: /^Pay/ }).click()
  await appears(requester.page.getByText("Everyone’s paid"))
})

test("a payer with no account says they paid a share their own way, and the requester confirms it", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(2 * FLOW_TIMEOUT)
  const { page } = await person(browser, baseURL, "vr")
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"])

  await page.getByRole("link", { name: "zk.money home" }).click()
  await page.getByRole("button", { name: /^Split a bill/ }).click()
  await page.getByLabel("Bill total").fill("20")
  await page.getByLabel("Note (optional)").fill("Museum")
  await page.getByLabel("Add a name or @tag").fill("Sam")
  await page.getByRole("button", { name: "Add", exact: true }).first().click()
  await page.getByRole("button", { name: "Continue" }).click()
  await page.getByRole("button", { name: "Add a way to pay" }).click()
  await page.getByRole("button", { name: "Something else" }).click()
  await page.getByLabel("Email or PayPal.Me link").fill("e2e@example.com")
  await page.getByRole("button", { name: "Add payment method" }).click()
  await page.getByRole("button", { name: "Create link" }).click()
  await page.getByRole("button", { name: "Copy link" }).click()
  const link = new URL(await page.evaluate(() => navigator.clipboard.readText()))

  const visitor = await visit(browser, link, baseURL)
  await visitor.getByText("Sam", { exact: true }).click()
  await visitor.getByRole("button", { name: "Continue" }).click()
  await visitor.getByRole("button", { name: /PayPal/ }).click()
  // The voucher follows the split in a transaction of its own, and the page says so until it lands.
  const sentIt = visitor.getByRole("button", { name: "I’ve sent it" })
  await expect(async () => {
    await mineBlocks(1)
    if (await sentIt.isEnabled({ timeout: 1_000 })) await sentIt.click()
    await expect(visitor.getByText(/You paid your .* share/)).toBeVisible({ timeout: 15_000 })
  }).toPass({ timeout: 300_000 })

  await appears(page.getByText("Says they paid by PayPal"))
  await page.getByRole("button", { name: "Confirm", exact: true }).click()
  await page.getByRole("button", { name: "Yes, it arrived" }).click()
  await expect(page.getByText(/Confirmed by you/)).toBeVisible({ timeout: 60_000 })
})

test("a requester marks shares paid that nobody reported, and the link shows them paid", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(2 * FLOW_TIMEOUT)
  const { page } = await person(browser, baseURL, "mk")
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"])

  // Sam and Kim have a share each, and anyone with the link can pay the third.
  await page.getByRole("link", { name: "zk.money home" }).click()
  await page.getByRole("button", { name: /^Split a bill/ }).click()
  await page.getByLabel("Bill total").fill("40")
  await page.getByLabel("Note (optional)").fill("Boat")
  for (const name of ["Sam", "Kim"]) {
    await page.getByRole("button", { name: "More people" }).click()
    await page.getByLabel("Add a name or @tag").fill(name)
    await page.getByRole("button", { name: "Add", exact: true }).first().click()
  }
  await page.getByRole("button", { name: "Continue" }).click()
  await page.getByRole("button", { name: "Create link" }).click()
  await page.getByRole("button", { name: "Copy link" }).click()
  const link = new URL(await page.evaluate(() => navigator.clipboard.readText()))
  const visitor = await visit(browser, link, baseURL)
  // The requester's own row reads paid from the start.
  const paidRows = visitor.getByText("Paid", { exact: true })
  await expect(paidRows).toHaveCount(1)

  const markPaid = async (row: string) => {
    await page
      .locator(".zkm-settings-row")
      .filter({ hasText: row })
      .getByRole("button", { name: "Mark as paid" })
      .click()
    await page.getByRole("dialog").getByRole("button", { name: "Mark as paid" }).click()
  }
  await markPaid("Sam")
  await expect(page.getByText("1 of 3 paid")).toBeVisible({ timeout: 60_000 })
  await reads(visitor, link, paidRows.nth(1))

  await markPaid("Kim")
  await markPaid("1 more person can pay with the link")
  await expect(page.getByText("Everyone’s paid")).toBeVisible({ timeout: 60_000 })
  await reads(visitor, link, visitor.getByText("Everyone has paid their share"))
})
