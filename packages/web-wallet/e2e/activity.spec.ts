import { expect, test, type Page } from "@playwright/test"
import { addVirtualAuthenticator, forwardBrowserProblems, onboard } from "./helpers"

// Activity (ULT-673): the Transaction Card component and the Transactions / Pending
// tabs. Onboards once against the local stack, then seeds the persisted stores the
// feed reads (TransactionStorage + RequestStorage are local-first), so every card
// type and status renders without proving each flow end to end here — the flows
// themselves are covered by the paylink/onboarding specs.
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 2_400_000)

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

// Keys are WebStorageAdapter-prefixed ("obsidion." + store key).
const TX_KEY = "obsidion.obsidion_transactions"
const REQUESTS_KEY = "obsidion.obsidion.payment-requests.v1"

function seededTransactions(now: number) {
  const token = { name: "zkUSD", symbol: "zkUSD", amount: 25, price: 1 }
  return [
    // Completed send to a tag → title = tag, ".zk.money" sub-label, timestamp.
    {
      action: "send",
      token: { ...token, amount: 45 },
      to: "cyphergirl",
      timestamp: now - 2 * HOUR,
      status: "success",
      txHash: `0x${"11".repeat(32)}`,
    },
    // Processing send → clock icon, "Sending...", no timestamp.
    {
      action: "send",
      token: { ...token, amount: 12 },
      to: "cyphergirl",
      timestamp: now - 1 * HOUR,
      status: "pending",
      txHash: "",
      queueId: "q-processing",
    },
    // Failed send → renders as Cancelled (no separate error card).
    {
      action: "send",
      token: { ...token, amount: 31 },
      to: "cyphergirl",
      timestamp: now - 3 * HOUR,
      status: "failed",
      txHash: `0x${"22".repeat(32)}`,
    },
    // Completed receive yesterday → green amount, "Yesterday" group.
    {
      action: "receive",
      token: { ...token, amount: 34.87 },
      from: "niall",
      timestamp: now - DAY,
      status: "success",
      txHash: `0x${"33".repeat(32)}`,
    },
  ]
}

function seededRequests(now: number) {
  return {
    requests: [
      // Incoming request → active "You owe" card with Decline / Send.
      {
        id: "req-incoming",
        contactTag: "theo",
        amount: 50.25,
        asset: "zkUSD",
        direction: "incoming",
        status: "pending",
        createdAt: now - 30 * 60 * 1000,
        kind: "contact",
      },
      // Outgoing contact request → active "Owes you" card with Cancel / Remind.
      {
        id: "req-outgoing",
        contactTag: "niall",
        amount: 250,
        asset: "zkUSD",
        direction: "outgoing",
        status: "pending",
        createdAt: now - 45 * 60 * 1000,
        kind: "contact",
      },
      // Outgoing link request → active "Unpaid" card titled "Requested via paylink".
      {
        id: "req-link",
        contactTag: "",
        amount: 10,
        asset: "zkUSD",
        direction: "outgoing",
        status: "pending",
        createdAt: now - DAY - HOUR,
        kind: "link",
      },
    ],
  }
}

async function openActivity(page: Page) {
  await page.getByRole("button", { name: "Activity" }).first().click()
  await expect(page.getByRole("dialog", { name: "Activity" })).toBeVisible()
}

test("activity modal: transaction cards, tabs, date groups, in-place actions", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT + 300_000)
  const handle = `act${Date.now().toString(36)}`
  forwardBrowserProblems(page)
  await addVirtualAuthenticator(context, page)
  await onboard(page, handle, FLOW_TIMEOUT)

  // Fresh account: both tabs render their empty states.
  await openActivity(page)
  const dialog = page.getByRole("dialog", { name: "Activity" })
  await expect(dialog.getByTestId("activity-empty")).toContainText("Nothing here yet")
  await dialog.getByTestId("activity-tab-pending").click()
  await expect(dialog.getByTestId("activity-tab-pending")).toHaveText("Pending")
  await expect(dialog.getByTestId("activity-empty")).toContainText("Nothing pending")
  await dialog.getByRole("button", { name: "Close" }).click()
  await expect(page.getByRole("dialog", { name: "Activity" })).not.toBeVisible()

  // Seed the persisted stores the feed reads, then reload so they hydrate.
  await page.evaluate(
    ({ txKey, reqKey, txs, reqs }) => {
      localStorage.setItem(txKey, JSON.stringify(txs))
      localStorage.setItem(reqKey, JSON.stringify(reqs))
    },
    {
      txKey: TX_KEY,
      reqKey: REQUESTS_KEY,
      txs: seededTransactions(Date.now()),
      reqs: seededRequests(Date.now()),
    },
  )
  await page.reload()
  // The MSK is memory-only, so a refreshed session lands on the unlock gate.
  await page.getByRole("button", { name: "Unlock with passkey" }).click({ timeout: 360_000 })
  await expect(page.getByText("Total private balance")).toBeVisible({ timeout: FLOW_TIMEOUT })

  // Home's list renders the same shared card component.
  await expect(page.getByTestId("transaction-card").first()).toBeVisible()

  await openActivity(page)

  // Transactions tab: terminal + in-progress of every type, grouped under date headers.
  const headers = dialog.getByTestId("activity-date-header")
  await expect(headers.first()).toHaveText("Today")
  await expect(headers.nth(1)).toHaveText("Yesterday")

  const completedSend = dialog
    .getByTestId("transaction-card")
    .filter({ hasText: "cyphergirl" })
    .filter({ hasText: ".zk.money" })
  await expect(completedSend).toHaveCount(1)
  await expect(completedSend).toHaveAttribute("data-status", "completed")

  const processing = dialog.locator('[data-testid="transaction-card"][data-status="processing"]')
  await expect(processing).toHaveCount(1)
  await expect(processing).toContainText("Sending...")

  const cancelled = dialog.locator('[data-testid="transaction-card"][data-status="cancelled"]')
  await expect(cancelled).toHaveCount(1)
  await expect(cancelled).toContainText("Cancelled")

  const receive = dialog.getByTestId("transaction-card").filter({ hasText: "niall" })
  await expect(receive).toContainText("+$34.87")

  // Active cards live in Pending only — the Transactions tab shows none.
  await expect(
    dialog.locator('[data-testid="transaction-card"][data-status="active"]'),
  ).toHaveCount(0)

  // Card tap opens the transaction detail modal.
  await completedSend.getByRole("button", { name: "Open transaction details" }).click()
  await expect(page.getByText("Transaction ID")).toBeVisible()
  await page.getByRole("button", { name: "Close" }).last().click()

  // Pending tab: live count, only actionable cards, correct chip + action pairs.
  await dialog.getByTestId("activity-tab-pending").click()
  await expect(dialog.getByTestId("activity-tab-pending")).toHaveText("Pending 3")
  await expect(dialog.getByTestId("transaction-card")).toHaveCount(3)

  const youOwe = dialog.getByTestId("transaction-card").filter({ hasText: "@theo" })
  await expect(youOwe).toContainText("You owe")
  await expect(youOwe.getByRole("button", { name: "Decline" })).toBeVisible()
  await expect(youOwe.getByRole("button", { name: "Send" })).toBeVisible()

  const owesYou = dialog.getByTestId("transaction-card").filter({ hasText: "@niall" })
  await expect(owesYou).toContainText("Owes you")
  await expect(owesYou.getByRole("button", { name: "Cancel" })).toBeVisible()
  await expect(owesYou.getByRole("button", { name: "Remind" })).toBeVisible()

  const linkRequest = dialog
    .getByTestId("transaction-card")
    .filter({ hasText: "Requested via paylink" })
  await expect(linkRequest).toContainText("Unpaid")
  await expect(linkRequest.getByRole("button", { name: "Cancel" })).toBeVisible()

  // Send on a received request routes into the pay flow (ULT-670).
  await youOwe.getByRole("button", { name: "Send" }).click()
  await expect(page).toHaveURL(/\/contacts\/theo\/send$/)
  // Back lands on /activity, which renders the modal again (fresh tab state).
  await page.goBack()
  await expect(dialog).toBeVisible()
  await dialog.getByTestId("activity-tab-pending").click()

  // Declining removes the request from Activity entirely — no terminal card.
  await dialog
    .getByTestId("transaction-card")
    .filter({ hasText: "@theo" })
    .getByRole("button", { name: "Decline" })
    .click()
  await expect(dialog.getByTestId("transaction-card").filter({ hasText: "@theo" })).toHaveCount(0)
  await expect(dialog.getByTestId("activity-tab-pending")).toHaveText("Pending 2")

  // Cancelling removes it too.
  await dialog
    .getByTestId("transaction-card")
    .filter({ hasText: "Requested via paylink" })
    .getByRole("button", { name: "Cancel" })
    .click()
  await expect(dialog.getByTestId("activity-tab-pending")).toHaveText("Pending 1")

  // Neither declined nor cancelled items persist on the Transactions tab.
  await dialog.getByTestId("activity-tab-transactions").click()
  await expect(dialog.getByTestId("transaction-card").filter({ hasText: "@theo" })).toHaveCount(0)
  await expect(
    dialog.getByTestId("transaction-card").filter({ hasText: "Requested via paylink" }),
  ).toHaveCount(0)
})
