import { execSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "@playwright/test"
import { addVirtualAuthenticator, forwardBrowserProblems, onboard } from "./helpers"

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
const BACKEND_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../backend")
const FUND_AMOUNT = (100n * 10n ** 18n).toString()
const MANIFEST_URL = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"

test("migration detection: historic-deployment funds pop the modal", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT + 420_000)
  const handle = `md${Date.now().toString(36)}`
  forwardBrowserProblems(page)
  await addVirtualAuthenticator(context, page)

  const address = await onboard(page, handle, FLOW_TIMEOUT)

  // Fund via the stored-unclaimed-deposit rail; the parked deposit only becomes balance-visible
  // notes at create-time (redeemPendingDeposits' sole caller is createSponsoredLink), so a $5
  // link create follows.
  const fundOut = execSync(
    `pnpm exec tsx scripts/fundSandboxOxideDeposit.ts ${address} ${FUND_AMOUNT}`,
    { cwd: BACKEND_DIR, stdio: "pipe", timeout: 400_000 },
  ).toString()
  const paramsMatch = fundOut.match(/DEPOSIT_PARAMS: (\{.*\})/)
  if (!paramsMatch)
    throw new Error(`funding script produced no DEPOSIT_PARAMS:\n${fundOut.slice(-800)}`)
  await page.evaluate((p) => {
    localStorage.setItem("webwallet.pendingDeposits", JSON.stringify([p]))
    // The deposit screen's first-visit disclaimer would sit over the Generate button below.
    localStorage.setItem("webwallet.hide-deposit-privacy-disclaimer", "true")
  }, JSON.parse(paramsMatch[1]!))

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
  await raceErrorModal(page, "Additional information")

  // Balance lands as real notes: $100 deposit − $5 escrowed, plus the registration deposit's
  // remainder whenever its sweep credits — so assert the redemption landed (≥ $95), not a fixed
  // figure. The hero balance is the only bare $N.NN element on Home (rows carry +/− prefixes).
  await page.getByRole("button", { name: "Close" }).click()
  await page.getByRole("button", { name: "Home" }).click()
  await expect
    .poll(
      async () => {
        const text = await page
          .getByText(/^\$[\d,]+\.\d{2}$/)
          .first()
          .textContent()
          .catch(() => null)
        return text ? Number.parseFloat(text.replace(/[$,]/g, "")) : 0
      },
      { timeout: 240_000, intervals: [5_000] },
    )
    .toBeGreaterThanOrEqual(95)

  // Publish a genuine same-rollup SIPA, then fund it directly on L1. The wallet's own deposit
  // record is cleared before the roll: the historic probe must rediscover the identity from the
  // retired broadcaster note alone. Depending on relayer timing it will be either an L1 balance
  // (in transit) or a Sweep whose deposit nullifier is still absent (unclaimed); both are residual.
  await page.getByRole("navigation").getByRole("button", { name: "Deposit" }).click()
  // A pooled pre-broadcast address shows on its own; an empty pool leaves the Generate fallback.
  const addrButton = page.locator(".ww-deposit__addr")
  const generateButton = page.getByRole("button", { name: "Generate" })
  await expect(addrButton.or(generateButton).first()).toBeVisible({ timeout: 240_000 })
  if (await generateButton.isVisible()) await generateButton.click()
  // The address renders only after its broadcast lands, so it is sweepable once visible.
  await expect(addrButton).toBeVisible({ timeout: 900_000 })
  const sipa = (await addrButton.getAttribute("title"))!
  execSync(
    // Above the deposit-fee floor so the relayer CAN sweep. The roll below is what blocks the
    // user-side L2 claim: the app reboots into the fake deployment seconds after funding, so its
    // own sync never claims on the historic one — the sweep lands as an unclaimed deposit.
    `pnpm exec tsx scripts/fundSipaSandbox.ts --sipa ${sipa} --amount 300000000000 --skipBlockAdvance`,
    { cwd: BACKEND_DIR, stdio: "pipe", timeout: 400_000 },
  )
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
