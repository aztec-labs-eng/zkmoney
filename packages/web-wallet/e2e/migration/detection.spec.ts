import { expect, test } from "@playwright/test"
import { addVirtualAuthenticator, forwardBrowserProblems, raceErrorModal } from "../support/browser"
import { fundSipaAddress, fundWalletBalance } from "../support/l1"
import { onboard } from "../support/onboarding"
import { navigateTo, pollBalance, waitForDepositPool } from "../support/wallet"

// The funds-gated "Migration detected" modal, against REAL residuals: onboard + fund on the
// sandbox deployment (stored-unclaimed-deposit rail + one $5 link create to redeem it into
// notes), then re-route the oxide manifest so `current` becomes a fake new deployment and
// `history[0]` becomes the REAL deployment the account holds funds on. The boot probe finds the
// genuine balance on the (now-historic) l2Token and pops the modal. Close is session-only —
// a reload re-detects, by design.
//
// The fake `current` keeps every service URL real (enclave/resolver/registry) so boot survives;
// only portal/l2Token/pool are rolled. ContractService consumes the same stubbed manifest —
// lazily, and the fake token is never dialed at boot. Background console noise from rails
// probing the fake tuple is expected: no collectPageErrors here.
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 2_400_000)
const FUND_AMOUNT = 100n * 10n ** 18n
const MANIFEST_URL = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"

test("migration detection: historic-deployment funds pop the modal", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = `md${Date.now().toString(36)}`
  forwardBrowserProblems(page)
  await addVirtualAuthenticator(context, page)

  const address = await onboard(page, handle, FLOW_TIMEOUT)

  // Fund via the stored-unclaimed-deposit rail; the parked deposit only becomes balance-visible
  // notes at create-time (redeemPendingDeposits' sole caller is createSponsoredLink), so a $5
  // link create follows.
  await fundWalletBalance(page, address, FUND_AMOUNT)

  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill("5")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByText("Charged amount")).toBeVisible()
  // The CTA reads "Connecting…" until the background TEE signer connect lands; bound that wait.
  await expect(page.getByRole("button", { name: "Create paylink" })).toBeEnabled({
    timeout: 180_000,
  })
  await page.getByRole("button", { name: "Create paylink" }).click()
  await raceErrorModal(page, "Additional information", 600_000)

  // Balance lands as real notes: $100 deposit − $5 escrowed, plus the registration deposit's
  // remainder whenever its sweep credits — so assert the redemption landed (≥ $95), not a fixed
  // figure.
  await page.getByRole("button", { name: "Close" }).click()
  await page.getByRole("navigation").getByRole("button", { name: "Home", exact: true }).click()
  await pollBalance(page, 240_000).toBeGreaterThanOrEqual(95)

  // Publish a genuine same-rollup SIPA, then fund it directly on L1. The wallet's own deposit
  // record is cleared before the roll: the historic probe must rediscover the identity from the
  // retired broadcaster note alone. Depending on relayer timing it will be either an L1 balance
  // (in transit) or a Sweep whose deposit nullifier is still absent (unclaimed); both are residual.
  await waitForDepositPool(page)
  await navigateTo(page, "Deposit")
  // The privacy disclaimer fronts the screen on first arrival; it would also sit over the
  // migration modal after the reload below.
  const gotIt = page.getByRole("button", { name: "Got it!" })
  if (await gotIt.isVisible({ timeout: 15_000 }).catch(() => false)) await gotIt.click()
  const addrButton = page.getByTestId("deposit-address")
  await expect(addrButton).toBeVisible({ timeout: 60_000 })
  const sipa = (await addrButton.getAttribute("title"))!
  // Above the deposit-fee floor so the relayer CAN sweep. The roll below is what blocks the
  // user-side L2 claim: the app reboots into the fake deployment seconds after funding, so its
  // own sync never claims on the historic one — the sweep lands as an unclaimed deposit.
  await fundSipaAddress(sipa, 300_000_000_000n)
  // Drop the wallet's own record so the rebooted app holds no storage trace of this SIPA — the
  // probe's rediscovery must run from the broadcaster note + L1 alone.
  await page.evaluate(() => {
    const id = localStorage.getItem("webwallet.storageId")
    if (id) localStorage.removeItem(`obsidion.${id}.@obsidion/sipa-deposits/records`)
  })

  // Steady state: the real sandbox manifest has history: [] — no modal.
  await expect(page.getByTestId("migration-detected-modal")).toHaveCount(0)

  // Roll the deployment out from under the app: current = fake portal/l2Token/pool (newer
  // timestamp), history[0] = the REAL deployment the funds live on.
  const real = await (await page.request.get(MANIFEST_URL)).json()
  const realCurrent = real.versions.v4.current
  const fake = structuredClone(real)
  fake.versions.v4.history = [realCurrent]
  fake.versions.v4.current = {
    ...realCurrent,
    portal: "0x" + "11".repeat(20),
    l2Token: "0x" + "22".repeat(32),
    pool: "0x" + "33".repeat(20),
    timestamp: new Date().toISOString(),
  }
  await page.route("**/oxide/sandbox.json", (route) =>
    route.fulfill({ json: fake, headers: { "access-control-allow-origin": "*" } }),
  )

  // Reboot into the rolled world: the probe finds the real balance on the historic l2Token.
  await page.reload()
  await page.getByRole("button", { name: "Unlock with passkey" }).click()
  const modal = page.getByTestId("migration-detected-modal")
  await expect(modal).toBeVisible({ timeout: 240_000 })
  await expect(modal.getByText("Migration detected")).toBeVisible()
  // The retiring (real) portal is named in the residual line.
  const shortRealPortal = `${realCurrent.portal.slice(0, 6)}…${realCurrent.portal.slice(-4)}`
  await expect(modal.getByText(shortRealPortal, { exact: false })).toBeVisible()

  // Session dismiss only…
  await modal.getByRole("button", { name: "Close" }).click()
  await expect(page.getByTestId("migration-detected-modal")).toHaveCount(0)

  // …so a fresh boot re-detects: funds on a retired deployment stay loud until migrated.
  await page.reload()
  await page.getByRole("button", { name: "Unlock with passkey" }).click()
  await expect(page.getByTestId("migration-detected-modal")).toBeVisible({ timeout: 240_000 })
})
