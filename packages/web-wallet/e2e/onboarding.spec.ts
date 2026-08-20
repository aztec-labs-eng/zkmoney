import { expect, test } from "@playwright/test"
import { addVirtualAuthenticator, onboard, wipeBrowserData } from "./helpers"

// The real-components onboarding flow (test plan §1 exit criterion, first half):
// passkey (PRF) → MSK → L2 account → gasless L1 NameClaim through account-service.
// The ClaimFPC subscribe_with_name_claim carrying the sponsored account setup is
// deferred: the first transaction-submitting flow batches it into its own tx,
// recovering the claim witness from the Registry's NameClaimed log. The X session
// runs in account-service test mode (sandbox); everything else is live. The
// stage-by-stage on-chain assertions live in `onboard` (helpers.ts).
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 2_400_000)

test("onboarding: passkey → L1 claim → home (setup deferred)", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT + 420_000)
  const handle = `pw${Date.now().toString(36)}`
  await addVirtualAuthenticator(context, page)

  await onboard(page, handle, FLOW_TIMEOUT)
  // The nav shows the claimed handle from the persisted identity.
  await expect(page.getByText(`@${handle}`).first()).toBeVisible()

  // Deposit-picker coda: the Add-funds screen renders its Token/Network rows off the live
  // manifest — the symbol is the manifest token's on-chain `symbol()` read. Off mainnet the pool
  // accepts only that token, so the picker is a single static row (USDC/USDT are mainnet-only).
  // In-app navigation, not goto: a reload locks the session behind the passkey gate.
  await page.getByRole("button", { name: "Add funds" }).click()
  await expect(page.getByText("Token", { exact: true })).toBeVisible()
  await expect(page.getByText("DAI", { exact: true })).toBeVisible()
  await expect(page.getByText("(ERC20)")).toBeVisible()
  await page.getByRole("button", { name: "Home" }).click()
  await expect(page.getByText("Total private balance")).toBeVisible({ timeout: 60_000 })

  // Recovery coda: a browser-data wipe kills the local records but the passkey
  // survives in the authenticator. /enter is passkey-first — the assertion
  // re-derives the MSK (fresh-browser path: pubkey recovered from two
  // assertions) and the claim is reverse-looked-up on the L1 Registry from the
  // predicted account. With no local session to name it, the recovered account
  // lands on the "Account found" confirm step, where the tag is typed to finish
  // (the chain stores only its hash).
  await wipeBrowserData(context, page)
  // The identity is gone, so the wallet route bounces to /claim — a redirect the guard only reaches
  // once the PXE is up, which is why the wipe above has to leave a clean store behind it.
  await page.goto("/")
  const retry = page.getByRole("button", { name: "Retry" })
  const signUp = page.getByRole("button", { name: /Sign up with/ })
  for (let i = 0; i < 5 && !(await signUp.isVisible()); i++) {
    await expect(signUp.or(retry)).toBeVisible({ timeout: 120_000 })
    if (await retry.isVisible()) await retry.click({ timeout: 5_000 }).catch(() => {})
  }
  await expect(page).toHaveURL(/\/claim$/)
  await page.goto("/enter")
  const passkey = page.getByRole("button", { name: "Continue with passkey" })
  // A clean store boots first time; the Retry lane stays for the ordinary flakes (a slow node, a
  // sequencer hiccup) that the app surfaces the same way.
  for (let i = 0; i < 5 && !(await passkey.isVisible()); i++) {
    await expect(passkey.or(retry)).toBeVisible({ timeout: 120_000 })
    if (await retry.isVisible()) await retry.click({ timeout: 5_000 }).catch(() => {})
  }
  await passkey.click()
  await expect(page.getByRole("heading", { name: "Account found" })).toBeVisible({
    timeout: 600_000,
  })
  await page.getByRole("textbox", { name: "Your @tag" }).fill(handle)
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByText("Total private balance")).toBeVisible({ timeout: 600_000 })
  await expect(page.getByText(`@${handle}`).first()).toBeVisible()
})
