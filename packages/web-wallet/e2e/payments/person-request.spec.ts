import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import type { Browser, Locator } from "@playwright/test"
import { expect, test, type Page } from "../support/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { mineBlocks } from "../support/chain"
import { onboard } from "../support/onboarding"
import { depositIntoWallet, navigateTo } from "../support/wallet"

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
  await appears(bubble(payer.page, "Taxi home").getByText("Declined"))
  await appears(bubble(requester.page, "Taxi home").getByText("Declined"))

  await bubble(payer.page, "Dinner").getByRole("button", { name: "Pay", exact: true }).click()
  await payer.page.getByRole("dialog").getByRole("button", { name: "Pay", exact: true }).click()
  await appears(bubble(requester.page, "Dinner").getByText("Paid"))

  // A split tells its tagged payer in the transaction that publishes it.
  await navigateTo(requester.page, "Portfolio")
  await requester.page.getByRole("button", { name: /^Split a bill/ }).click()
  await requester.page.getByLabel("Bill total").fill("20")
  await requester.page.getByLabel("Note (optional)").fill("Cabin")
  await requester.page.getByLabel("Add a name or @tag").fill(`@${payer.tag}`)
  await requester.page.getByRole("button", { name: "Add", exact: true }).first().click()
  await requester.page.getByRole("button", { name: "Continue" }).click()
  await requester.page.getByRole("button", { name: "Create link" }).click()

  await navigateTo(payer.page, "Requests")
  await appears(payer.page.getByTestId("requests").getByText("Cabin"))
})
