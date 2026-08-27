import { execSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "@playwright/test"
import {
  addVirtualAuthenticator,
  forwardBrowserProblems,
  hasCachedNameClaim,
  onboard,
} from "./helpers"

// The paylink rail on the REAL (oxide/asserted) token, end to end:
// onboard (ClaimFPC subscription) → fund via the bridge's stored-unclaimed-
// deposit rail (L1 portal deposit; the browser PXE stores the hint and the
// first spend claims it lazily IN the same tx) → create a DIRECT link
// (ClaimFPC-sponsored, TEE-attested deposit on a counterfactual escrow,
// single sim, in-browser proof) → claim it (sponsored claim(recipient),
// recipient-authorized) → create an EMAIL-locked link on the same rail
// (escrow bound to the recipient email's hash; web is create-only — claiming
// an email link is app-side, so the link view shows the lock and no claim
// CTA) → wait out the e2e-shortened email claim window and RECLAIM the
// escrow (sponsored, sender-authorized refund). Requires the mock enclave
// registered (--with-enclave). Reaching "Claimed" proves both sponsored TEE
// txs mined and the escrow paid.
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 2_400_000)
const BACKEND_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../backend")
const FUND_AMOUNT = (100n * 10n ** 18n).toString()

test("paylink: sponsored create → sponsored claim", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT + 420_000)
  const handle = `pl${Date.now().toString(36)}`
  forwardBrowserProblems(page)
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])

  const address = await onboard(page, handle, FLOW_TIMEOUT)

  // Fund: L1 portal deposit addressed to this account; the STORE PARAMS go
  // into localStorage, where the gateway redeems them (free utility sim) and
  // the paylink deposit claims them lazily in-tx.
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

  // Create: payment-link card → amount → confirm → sponsored deposit (one
  // passkey signature covers the escrow's funding pull; the proof runs
  // in-browser). The ClaimFPC subscribe (+ account setup) landed with the
  // registration broadcast during onboarding, so this tx rides `sponsor`.
  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill("5")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByText("Charged amount")).toBeVisible()
  // The CTA reads "Connecting…" until the background TEE signer connect lands.
  // Assert it flips within a bounded window — a bricked connect should fail
  // here in minutes, not eat the whole test timeout on the click below.
  await expect(page.getByRole("button", { name: "Create paylink" })).toBeEnabled({
    timeout: 180_000,
  })
  await page.getByRole("button", { name: "Create paylink" }).click()
  // Success is the created link's own detail sheet over Activity.
  await raceErrorModal(page, "Additional information")
  // `sponsor` reverts without a subscription note, so the sponsored create + claim landing is what
  // proves the subscribe. The NameClaim artifacts are deliberately KEPT: the subscription
  // nullifier is siloed per FPC instance, so they subscribe again on the next one.
  expect(await hasCachedNameClaim(page, address)).toBe(true)

  // View: the link is self-contained in the fragment. Amounts render at the
  // token's real decimals (formatUnits), so 5 tokens display as "$5".
  await openCopiedLink(page)
  await expect(page.getByText("$5", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText("Unclaimed")).toBeVisible({ timeout: 60_000 })

  // Claim: sponsored, payout to the active account.
  await page.getByRole("button", { name: "Claim privately" }).click()
  await raceErrorModal(page, "Claimed to your account")

  // ── Email-locked create on the same sponsored rail. The escrow binds the
  // recipient email's hash + the zkJWT vkey + the OidcKeyRegistry; web is
  // create-only, so the link view must show the lock and offer NO claim CTA.
  await page.getByRole("button", { name: "Go to wallet" }).click()
  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill("3")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("switch").click()
  await page.getByPlaceholder("recipient@example.com").fill("friend@example.com")
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByText("Validation")).toBeVisible()
  await expect(page.getByText("friend@example.com")).toBeVisible()
  await expect(page.getByRole("button", { name: "Create paylink" })).toBeEnabled({
    timeout: 180_000,
  })
  await page.getByRole("button", { name: "Create paylink" }).click()
  await raceErrorModal(page, "Additional information")

  // View: flavor + email hint decode from the fragment alone; claiming is handed off to the app.
  // The e2e build shortens EMAIL claim windows to 90s of CHAIN time
  // (VITE_E2E_EMAIL_CLAIM_WINDOW_SECONDS), and a sandbox with a live block ticker warps the chain
  // clock ~72s per block — so the window can already be gone by this view. The open-window
  // assertions run only while it holds (CI runs --no-ticker, so it always holds there).
  await openCopiedLink(page)
  const expiredNotice = page.getByText("expired unclaimed")
  const lockedHint = page.getByText("locked to friend@example.com")
  await expect(lockedHint.or(expiredNotice).first()).toBeVisible({ timeout: 60_000 })
  if (!(await expiredNotice.isVisible())) {
    await expect(page.getByText("Unclaimed", { exact: true })).toBeVisible({ timeout: 60_000 })
    await expect(page.getByRole("button", { name: "Claim privately" })).toHaveCount(0)
    // CopyableLinkRow (aria-label) plus the footer CTA both expose "Copy link"; pin the primary button.
    await expect(
      page.getByRole("button", { name: "Copy link" }).filter({ hasText: "Copy link" }),
    ).toBeVisible()

    // ── Drive the expiry: each mined block warps the sandbox clock ~72s, so three empty blocks
    // land well past the window.
    execSync("pnpm sandbox:drive-blocks", {
      cwd: BACKEND_DIR,
      stdio: "pipe",
      timeout: 300_000,
      env: { ...process.env, DRIVE_BLOCKS_COUNT: "3" },
    })
  }
  // ── Reclaim: reload (the MSK is memory-lost, so the creator re-unlocks with the passkey) and
  // reclaim the escrow — a ClaimFPC-sponsored, sender-authorized refund_post_claim.
  await page.reload()
  await expect(page.getByText("expired unclaimed")).toBeVisible({ timeout: 60_000 })
  await page.getByRole("button", { name: "Sign in with passkey" }).click()
  await expect(page.getByRole("button", { name: "Reclaim funds" })).toBeVisible({
    timeout: 120_000,
  })
  await page.getByRole("button", { name: "Reclaim funds" }).click()
  await raceErrorModal(page, "Refunded to your account")
})

/**
 * From the created link's detail sheet: copy the claim URL and open it in-app. An in-app push (not
 * `page.goto`) keeps the unlocked session — a reload would memory-lose the MSK.
 */
async function openCopiedLink(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Copy paylink" }).click()
  const url = await page.evaluate(() => navigator.clipboard.readText())
  expect(url).toContain("/link#")
  await page.evaluate((href) => {
    history.pushState(null, "", href)
    dispatchEvent(new PopStateEvent("popstate"))
  }, url)
}

/** Wait for `successText`, failing FAST with the modal report if an error surfaces instead. */
async function raceErrorModal(page: import("@playwright/test").Page, successText: string) {
  await Promise.race([
    page.getByText(successText).waitFor({ timeout: 600_000 }),
    page
      .getByRole("alertdialog")
      .waitFor({ timeout: 600_000 })
      .then(async () => {
        const body = await page.locator("body").innerText()
        throw new Error(`flow surfaced an error instead of "${successText}": ${body.slice(0, 400)}`)
      }),
  ])
}
