import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "../support/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { CHAIN_POLL, mineBlocks } from "../support/chain"
import { onboard } from "../support/onboarding"
import { depositIntoWallet } from "../support/wallet"

/**
 * The card flows on `/dev/card`, with the person's own account as the cardholder: apply with the test proof, get
 * a card, make and register its vault, deposit from the primary balance, and pay a purchase from the vault.
 *
 * It needs a sandbox with the card services, and a build with the page and its addresses:
 *
 *   SANDBOX_CARD=1 pnpm sandbox:up
 *   J=/tmp/webwallet-sandbox-logs/card-sandbox.json
 *   VITE_CARD_SANDBOX=true CARD_CONTROL_TARGET=http://localhost:5110 \
 *     CARDHOLDER_API_TARGET=http://localhost:5111 CARD_VAULTS_TARGET=http://localhost:5113 \
 *     VITE_CARD_REGISTRY=$(node -p "require('$J').addresses.registry") \
 *     VITE_CARD_SERVICE_ACCOUNT=$(node -p "require('$J').addresses.cardServiceAccount") \
 *     pnpm test:e2e card/
 *
 * Without `VITE_CARD_SANDBOX` the build has no such page, and the spec is skipped before any fixture starts.
 */
const PRIMARY_TOKENS = 300n
const DEPOSIT_DOLLARS = 200
const PURCHASE_DOLLARS = 40
/** The card service reads each vault every 10 seconds, so it sees a deposit at its next read. */
const VAULT_READ_MS = 12_000
/** A vault call is proven in the browser. */
const PROVE = { timeout: 480_000 }

const step = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true })
const logged = (page: Page, text: string | RegExp) => page.getByRole("listitem").filter({ hasText: text })

/** Presses a step and waits for the line it logs. */
async function run(page: Page, name: string, line: string | RegExp, timeout = 60_000) {
  await step(page, name).click()
  await expect(logged(page, line).first()).toBeVisible({ timeout })
}

/** Reads the vault balances until the page shows `text`, mining a block between reads. */
async function vaultShows(page: Page, text: string) {
  await expect
    .poll(async () => {
      await mineBlocks(1)
      await step(page, "Read the vault balances").click()
      await expect(step(page, "Read the vault balances")).toBeEnabled({ timeout: 60_000 })
      return page.getByText(/^Vault: 0x/).innerText()
    }, CHAIN_POLL)
    .toContain(text)
}

test.skip(process.env.VITE_CARD_SANDBOX !== "true", "the build has no card page")

test("card: the account applies, gets a card, funds its vault and pays a purchase", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT * 3)

  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, "cardholder")
  await onboard(page, suiteHandle("cd"), FLOW_TIMEOUT)
  await depositIntoWallet(page, PRIMARY_TOKENS)

  // In-app, so the session stays unlocked: no link leads to the dev page.
  await page.evaluate(() => {
    history.pushState({}, "", "/dev/card")
    dispatchEvent(new PopStateEvent("popstate"))
  })
  await expect(page.getByRole("heading", { name: "Card sandbox" })).toBeVisible()

  await run(page, "Check eligibility (MX)", "Eligibility for MX: true")
  await run(page, "Apply with the test proof", "Application: pending")
  await run(page, "Approve as the provider", "The provider answered: approved")
  await run(page, "Read the application status", "Application: approved")
  await run(page, "Issue or read the card", /Card .+, last 4 \d{4}, active/)

  await run(page, "Deploy the vault", "The vault is deployed in transaction 0x", PROVE.timeout)
  await run(page, "Register the vault with the card service", "The card service answered: added")

  await page.getByLabel("Deposit, in dollars").fill(String(DEPOSIT_DOLLARS))
  await run(page, "Deposit from the primary balance", "The deposit is in transaction 0x", PROVE.timeout)
  await vaultShows(page, "Available $200.00 · held $0.00")

  await page.waitForTimeout(VAULT_READ_MS)
  await page.getByLabel("Purchase, in dollars").fill(String(PURCHASE_DOLLARS))
  await run(page, "Authorize a purchase", "The authorization of $40.00 is authorized")
  await vaultShows(page, "Available $160.00 · held $40.00")

  await run(page, "Settle the last purchase", "The settlement of $40.00 is sent")
  await vaultShows(page, "Available $160.00 · held $0.00")

  await run(page, "List the card transactions", "settled")

  // A locked card declines, and the vault holds nothing more.
  await run(page, "Lock or unlock", /Card .+ is locked/)
  await expect(logged(page, "· locked")).toBeVisible()
  await run(page, "Authorize a purchase", "The authorization of $40.00 is declined")
})
