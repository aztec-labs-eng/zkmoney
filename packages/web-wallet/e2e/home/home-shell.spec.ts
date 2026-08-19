import { execSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test, type Page } from "@playwright/test"
import { addVirtualAuthenticator, forwardBrowserProblems, onboard } from "../helpers"

// The desktop app shell owned by the Home issue: left nav (nine items, dividers, active pill),
// tag-scoped top bar, wallet card (empty → populated), right rail, Share @tag modal, and the
// screens-open-as-modals contract. One onboarding per spec run; assertions ride the same session.
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 2_400_000)
const BACKEND_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../backend")
const FUND_AMOUNT = (50n * 10n ** 18n).toString()

const NAV_LABELS = [
  "Home",
  "Contacts",
  "Deposit",
  "Send",
  "Receive",
  "Withdraw",
  "Activity",
  "Settings",
  "Log out",
]

async function closeScreenModal(page: Page): Promise<void> {
  // Clicking the dimmed backdrop returns to Home; the panel itself swallows clicks.
  await page.locator(".ww-screen-overlay").click({ position: { x: 8, y: 8 } })
  await expect(page.getByTestId("screen-modal")).toHaveCount(0)
}

test("home shell: nav, top bar, wallet card, rail, share @tag", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT + 420_000)
  const handle = `hm${Date.now().toString(36)}`
  forwardBrowserProblems(page)
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])

  const address = await onboard(page, handle, FLOW_TIMEOUT)

  // ── Left nav: all nine items in order, three dividers (after brand, before Settings, before
  // Logout), active pill on Home, and the history item labelled "Activity".
  const nav = page.getByTestId("left-nav")
  await expect(nav.locator(".wws-nav-item")).toHaveText(NAV_LABELS)
  await expect(nav.locator(".wws-nav-divider")).toHaveCount(3)
  await expect(nav.getByRole("button", { name: "Home" })).toHaveClass(/wws-nav-item--active/)
  await expect(nav.getByRole("button", { name: "Transactions" })).toHaveCount(0)

  // ── Top bar: tag-scoped search, bell, QR button, account block.
  const search = page.getByTestId("topbar-search")
  await expect(search.getByPlaceholder("Search @tag")).toBeVisible()
  await expect(search.getByText(".zk.money")).toBeVisible()
  await expect(page.getByTestId("topbar-bell")).toBeVisible()
  await expect(page.getByTestId("topbar-qr")).toBeVisible()
  const account = page.getByTestId("topbar-account")
  await expect(account.getByText(`@${handle}`)).toBeVisible()
  await expect(account.getByText(".zk.money")).toBeVisible()

  // ── Wallet card, empty state: zero balance and no transactions.
  await expect(page.getByTestId("wallet-empty")).toBeVisible()
  const empty = page.getByTestId("wallet-empty")
  // Scoped to the chips — the empty-state art also shows a bare "DAI" coin.
  for (const chip of ["DAI", "Ethereum ERC20", "Deposit", "Free"]) {
    await expect(empty.locator(".wws-chip").getByText(chip, { exact: true })).toBeVisible()
  }
  await expect(empty.getByRole("button", { name: "Deposit funds" })).toBeVisible()

  // ── The balance eye and Settings' "Hide balance" toggle are one state.
  await expect(page.getByTestId("balance-figure")).toHaveText("$0.00")
  await page.getByRole("button", { name: "Toggle balance visibility" }).click()
  await expect(page.getByTestId("balance-figure")).toHaveText("$••••••")
  await page.getByTestId("left-nav").getByRole("button", { name: "Settings" }).click()
  // Settings opens as a modal over the shell — nav and top bar stay visible behind it.
  await expect(page.getByTestId("screen-modal")).toBeVisible()
  await expect(page.getByTestId("left-nav")).toBeVisible()
  await expect(page.getByTestId("topbar-search")).toBeVisible()
  const hideToggle = page
    .locator(".zkm-settings-row", { hasText: "Hide balances" })
    .getByRole("switch")
  await expect(hideToggle).toBeChecked()
  await hideToggle.click()
  await closeScreenModal(page)
  await expect(page.getByTestId("balance-figure")).toHaveText("$0.00")

  // ── The four action buttons open Deposit, Send, Receive, Withdraw.
  await page.getByTestId("wallet-card").getByRole("button", { name: "Deposit", exact: true }).click()
  await expect(page.getByTestId("screen-modal")).toBeVisible()
  await expect(page).toHaveURL(/\/deposit$/)
  await closeScreenModal(page)
  await page.getByTestId("wallet-card").getByRole("button", { name: "Withdraw" }).click()
  await expect(page).toHaveURL(/\/withdraw$/)
  await closeScreenModal(page)
  await page.getByTestId("wallet-card").getByRole("button", { name: "Send", exact: true }).click()
  await expect(page.getByText("Send privately")).toBeVisible()
  await expect(page.getByText("Send money via paylink")).toHaveCount(2) // picker card + rail promo
  await page.getByRole("button", { name: "Close" }).click()
  await page
    .getByTestId("wallet-card")
    .getByRole("button", { name: "Receive", exact: true })
    .click()
  await expect(page.getByText("Request money")).toBeVisible()
  await page.getByRole("button", { name: "Close" }).click()

  // ── Right rail: order and content.
  const rail = page.getByTestId("right-rail")
  const cards = rail.locator("[data-testid^='rail-']")
  await expect(cards).toHaveCount(4)
  for (const [i, id] of [
    "rail-paylink-promo",
    "rail-share-tag",
    "rail-invite",
    "rail-ios",
  ].entries()) {
    await expect(cards.nth(i)).toHaveAttribute("data-testid", id)
  }
  await expect(rail.getByText("Send money via paylink")).toBeVisible()
  await expect(rail.getByText("iOS app release")).toBeVisible()
  await expect(rail.getByText("Coming out soon.")).toBeVisible()
  // Referral link is templated with the user's own tag.
  await expect(page.getByTestId("referral-link")).toHaveText(`invite.zk.money/?${handle}`)
  await rail.getByRole("button", { name: "Copy link" }).click()
  await expect(rail.getByRole("button", { name: "Copied!" })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    `https://invite.zk.money/?${handle}`,
  )

  // ── The paylink promo opens the Send paylink flow (as a modal over the shell).
  await page.getByTestId("rail-paylink-promo").click()
  await expect(page).toHaveURL(/\/links\/new$/)
  await expect(page.getByText("New payment link")).toBeVisible()
  await closeScreenModal(page)

  // ── Share @tag: both the top-bar QR button and the rail card open the modal.
  for (const open of [
    () => page.getByTestId("topbar-qr").click(),
    () => page.getByTestId("rail-share-tag").click(),
  ]) {
    await open()
    const modal = page.getByTestId("share-tag-modal")
    await expect(modal.getByText("Share @tag")).toBeVisible()
    await expect(modal.getByText("Let your friend find you directly.")).toBeVisible()
    await expect(modal.locator(".wws-share__qr")).toHaveAttribute(
      "data-qr-payload",
      `https://zk.money/payme/${handle}`,
    )
    await expect(modal.getByText(`${handle}.zk.money`)).toBeVisible()
    // Desktop never offers the scanner.
    await expect(modal.getByText("Scan instead")).toHaveCount(0)
    await modal.getByRole("button", { name: "Close" }).click()
  }
  // Both copy affordances copy the same value and confirm.
  await page.getByTestId("topbar-qr").click()
  const modal = page.getByTestId("share-tag-modal")
  await modal.getByRole("button", { name: "Copy @tag" }).click()
  await expect(modal.getByRole("button", { name: "Copied!" })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    `https://zk.money/payme/${handle}`,
  )
  await modal.getByRole("button", { name: "Copy tag link" }).click()
  await expect(modal.getByText("Copied!").first()).toBeVisible()
  await modal.getByRole("button", { name: "Close" }).click()

  // ── /payme/<tag> resolves to the pay destination for a claimed tag (self-pay here — the route
  // resolves the tag via the Registry and lands on the send flow).
  await page.goto(`/payme/${handle}`)
  // A full navigation drops the in-memory MSK — the unlock gate re-asserts via the virtual passkey.
  await page.getByRole("button", { name: "Unlock with passkey" }).click({ timeout: 360_000 })
  await expect(page).toHaveURL(new RegExp(`/contacts/${handle}/send$`), { timeout: 120_000 })
  await expect(page.getByText(`Send — @${handle}`)).toBeVisible()
  await closeScreenModal(page)
  await expect(page.getByTestId("wallet-card")).toBeVisible()

  // ── "Invite friends" dismisses via its X.
  await page.getByRole("button", { name: "Dismiss invite friends" }).click()
  await expect(page.getByTestId("rail-invite")).toHaveCount(0)

  // ── Fund, then run the account's first transaction (a sponsored paylink) so the wallet card
  // flips to the populated state — the proving banner must surface in the rail while it runs.
  const fundOut = execSync(
    `pnpm exec tsx scripts/fundSandboxAssertedDeposit.ts ${address} ${FUND_AMOUNT}`,
    { cwd: BACKEND_DIR, stdio: "pipe", timeout: 400_000 },
  ).toString()
  const paramsMatch = fundOut.match(/DEPOSIT_PARAMS: (\{.*\})/)
  if (!paramsMatch)
    throw new Error(`funding script produced no DEPOSIT_PARAMS:\n${fundOut.slice(-800)}`)
  await page.evaluate(
    (p) => localStorage.setItem("webwallet.pendingDeposits", JSON.stringify([p])),
    JSON.parse(paramsMatch[1]!),
  )
  await page.getByTestId("rail-paylink-promo").click()
  await page.getByLabel("Amount (zkUSD)").fill("5")
  await page.getByRole("button", { name: "Continue" }).click()
  await expect(page.getByRole("button", { name: "Create link" })).toBeEnabled({ timeout: 180_000 })
  await page.getByRole("button", { name: "Create link" }).click()
  // The proving banner inserts at the top of the rail while the private submission runs…
  const banner = page.getByTestId("proving-banner")
  await expect(banner).toBeVisible({ timeout: 120_000 })
  await expect(banner.getByText("Preparing paylink...")).toBeVisible()
  await expect(banner.getByRole("button", { name: "Open" })).toBeVisible()
  await expect(banner.locator(".wws-ring__pct")).toHaveText(/^%\d+$/)
  // …and leaves once the flow settles.
  await expect(page.getByText("Link created")).toBeVisible({ timeout: FLOW_TIMEOUT })
  await expect(banner).toHaveCount(0)
  await closeScreenModal(page)
  await expect(page.getByTestId("wallet-populated")).toBeVisible({ timeout: 120_000 })
  await expect(page.getByRole("tab", { name: "Transactions" })).toBeVisible()
  await expect(page.getByRole("tab", { name: "Pending" })).toBeVisible()

  // ── "View all" opens Activity on the tab that was active on Home.
  await page.getByRole("tab", { name: "Pending" }).click()
  await page.getByRole("button", { name: "View all" }).click()
  await expect(page).toHaveURL(/\/activity\?tab=pending$/)
  // Activity draws its own labeled dialog (not the generic screen panel) with Pending preselected.
  const activityDialog = page.getByRole("dialog", { name: "Activity" })
  await expect(activityDialog.getByTestId("activity-tab-pending")).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await activityDialog.getByRole("button", { name: "Close" }).click()
  await expect(activityDialog).toHaveCount(0)

  // ── Logout: destructive confirm (the shared settings LogoutConfirmModal), then back to /claim.
  // Scoped to the dialog — the populated card list carries its own Cancel action.
  const confirm = page.getByRole("dialog", { name: "Log out?" })
  await page.getByTestId("left-nav").getByRole("button", { name: "Log out" }).click()
  await expect(confirm).toBeVisible()
  await confirm.getByRole("button", { name: "Cancel" }).click()
  await page.getByTestId("left-nav").getByRole("button", { name: "Log out" }).click()
  await confirm.getByRole("button", { name: "Log out" }).click()
  await expect(page).toHaveURL(/\/claim$/)
})
