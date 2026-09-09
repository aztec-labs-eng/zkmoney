import { execFileSync, execSync, spawn, type ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "@playwright/test"
import { WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import { createPublicClient, encodeFunctionData, http, parseAbiItem } from "viem"
import {
  addVirtualAuthenticator,
  forwardBrowserProblems,
  raceErrorModal,
  readAccountStorage,
} from "../support/browser"
import { CHAIN_READ_POLL, pacedMiner } from "../support/chain"
import { fundSipaAddress, fundWalletBalance } from "../support/l1"
import { onboard } from "../support/onboarding"
import { navigateTo, pollBalance, waitForDepositPool } from "../support/wallet"

// Same-rollup portal migration, end to end in the browser against REAL rolls of the sandbox
// deployment (`oxide:sandbox:roll-portal`): onboard + fund on deployment A, leave value in every
// shape the residual probe looks for, roll A → B → C, then drive the "Migration detected" modal's
// Migrate and watch the balance land on C — funds stranded two deployments back, not one.
//
// Residuals left on A before the roll:
//   - a private balance (the stored-unclaimed-deposit rail + one $5 link create to redeem it);
//   - a SIPA published and funded on L1 with no wallet deposit record — the relayer sweeps it
//     into A, but the app reboots into B seconds later and never claims it, so broadcaster-note +
//     L1 discovery must keep surfacing it as swept-unclaimed (or in transit) after the roll;
//   - a withdrawal burned on A and not yet finalized — migration must leave it alone; portal A's
//     relayer still releases it to the EOA afterwards.
//
// Each roll appends the new deployment to `deployments[]` and snapshots the retiring one as
// sandbox.historic.json. Finalization on A and sweeping into C are different relayers' jobs, so the
// spec owns the relayers for its duration. The sandbox is consumed by the rolls — bring it up fresh
// (`pnpm sandbox:up`) before each run.
//
// Background console noise from rails re-probing the retired tuple is expected: no collectPageErrors.
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 2_400_000)
const MIGRATE_TIMEOUT = 1_800_000
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
const BACKEND_DIR = resolve(REPO_ROOT, "packages/backend")
const RELAYER_DIR = resolve(BACKEND_DIR, "oxide-relayer")
const LOG_DIR = resolve(REPO_ROOT, "packages/web-wallet/test-results/migration-relayers")
const FUND_AMOUNT = 100n * 10n ** 18n
const REGISTRY_URL = "http://localhost:8083"
const MANIFEST_URL = `${REGISTRY_URL}/oxide/sandbox.json`
/** The file the config-service serves at MANIFEST_URL, re-read per request. */
const MANIFEST_PATH = resolve(BACKEND_DIR, "config-service/generated/oxide/sandbox.json")
const L1_RPC_URL = "http://localhost:8545"
/** Unrelated EOA receiving the pre-roll withdrawal; fresh per run so a reused chain cannot leak
 *  an earlier run's release into the balance checks. */
const WITHDRAW_EOA = "0x" + randomBytes(20).toString("hex")
const WITHDRAW_AMOUNT = "10"
// WithdrawalStore key, under the account-scoped namespace.
const WITHDRAWALS_KEY = "@obsidion/withdrawals/records"

// Actions default to no timeout; a missing control must fail, not hang the 1h flow.
test.use({ actionTimeout: 120_000 })

test("portal roll A → B → C: residuals on A pop the modal, Migrate moves the balance to C", async ({
  context,
  page,
}) => {
  test.setTimeout(
    Number(process.env.E2E_HARD_TIMEOUT_MS ?? FLOW_TIMEOUT + MIGRATE_TIMEOUT + 1_200_000),
  )
  const handle = `md${Date.now().toString(36)}`
  forwardBrowserProblems(page)
  // The residual probe reports its per-deployment counts at info level; keep them in the run log.
  page.on("console", (msg) => {
    if (msg.type() === "info" && msg.text().startsWith("[migration]")) {
      console.log(`[browser:info] ${msg.text().slice(0, 500)}`)
    }
  })
  await addVirtualAuthenticator(context, page)
  const relayers: ChildProcess[] = []

  try {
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
    // remainder whenever its sweep credits — so assert the redemption landed (≥ $95), not a
    // fixed figure. The hero balance is the only bare $N.NN element on Home.
    await page.getByRole("button", { name: "Close" }).click()
    await navigateTo(page, "Home")
    await pollBalance(page, 240_000).toBeGreaterThanOrEqual(95)

    // Publish a genuine SIPA on A, then fund it directly on L1. The wallet's own deposit record
    // is dropped afterwards: the historic probe must rediscover the identity from the retired
    // broadcaster note alone.
    await waitForDepositPool(page)
    await navigateTo(page, "Deposit")
    // The privacy disclaimer fronts the screen on first arrival; it would also sit over the
    // migration modal after the reload below.
    const gotIt = page.getByRole("button", { name: "Got it!" })
    if (await gotIt.isVisible({ timeout: 15_000 }).catch(() => false)) await gotIt.click()
    const addrButton = page.getByTestId("deposit-address")
    await expect(addrButton).toBeVisible({ timeout: 60_000 })
    const sipa = (await addrButton.getAttribute("title"))!
    await navigateTo(page, "Home")

    // Burn a withdrawal on A right before the roll. $95 − $10 leaves $85 on A to migrate.
    await navigateTo(page, "Withdraw")
    await page.getByPlaceholder("e.g. Rainbow").fill("E2E wallet")
    await page.getByPlaceholder("Enter or paste address").fill(WITHDRAW_EOA)
    // Continue stays disabled until the recipient both parses and clears screening.
    const proceed = page.getByRole("button", { name: "Continue" })
    await expect(proceed).toBeEnabled({ timeout: 60_000 })
    await proceed.click()
    await page.getByPlaceholder(/^Minimum/).fill(WITHDRAW_AMOUNT)
    await page.getByRole("button", { name: "Withdraw money" }).click()
    // The CTA reads "Connecting…" until the TEE signer connect lands; bound that wait.
    await expect(page.getByRole("button", { name: "Confirm Withdrawal" })).toBeEnabled({
      timeout: 180_000,
    })
    await page.getByRole("button", { name: "Confirm Withdrawal" }).click()
    // The burn hands off at the passkey ceremony — no sheet follows — so the stored record's
    // phase is the signal that it mined. Both no record and a record stuck pre-mine read as not-yet.
    await expect
      .poll(
        async () => {
          const records = await readAccountStorage<Record<string, { phase: string }>>(
            page,
            WITHDRAWALS_KEY,
          )
          return records ? Object.values(records)[0]?.phase ?? "none" : "none"
        },
        { timeout: 300_000, intervals: [5_000] },
      )
      .toMatch(/l2_mined|awaiting_proven|finalizing_l1|done/)
    const manifestA = await manifestV4(page)
    expect(manifestA.deployments).toHaveLength(1)
    const token = manifestA.deployments[0].token as string
    const portalA = manifestA.deployments[0].portal as string

    // Steady state: history is empty — no modal.
    await expect(page.getByTestId("migration-detected-modal")).toHaveCount(0)

    // ---- Roll TWICE: A → B → C. The funds stay on A while the app boots into C, so the probe
    // must reach past the most recent retired deployment. Each roll snapshots the retiring
    // deployment as sandbox.historic.json and run.sh reads its manifest once at start, so the
    // historic relayer for A is spawned between the rolls. The launcher's relayer (started
    // against A) is replaced by: historic A (finalizes the withdrawal and the migration's burn),
    // historic B (idle), current C (sweeps the migration SIPA into portal C).
    // No shell: `sh -c "pkill -f …"` would match its own command line and be killed first.
    try {
      execFileSync("pkill", ["-f", "oxide-relayer/dest/bin/oxide-relayer.js"], { stdio: "ignore" })
    } catch {
      // nothing to kill
    }
    // Fund the A SIPA only now: with no relayer alive to sweep it before the roll, the live wallet
    // cannot claim it on A, and the historic relayer defers it (pool A is out of the shared
    // resolver's scope once it points at the rolled pool). It stays an in-transit residual.
    // Above the deposit-fee floor, in token units, as a real deposit would be.
    await fundSipaAddress(sipa, 300_000_000_000n * 10n ** 18n)
    // Drop the wallet's own record so the probe's rediscovery runs from the broadcaster note + L1
    // alone. In-app navigation only: a full reload locks the wallet behind the passkey prompt.
    await page.evaluate(() => {
      const id = localStorage.getItem("webwallet.storageId")
      if (id) localStorage.removeItem(`obsidion.${id}.@obsidion/sipa-deposits/records`)
    })
    const manifestB = await rollPortal(page, "a-to-b")
    const portalB = manifestB.deployments.at(-1).portal as string
    relayers.push(
      startRelayer("historic-a", `${REGISTRY_URL}/oxide/sandbox.historic.json`, portalA),
    )
    const manifestC = await rollPortal(page, "b-to-c")
    const portalC = manifestC.deployments.at(-1).portal as string
    expect(manifestC.deployments.map((d: { portal: string }) => d.portal.toLowerCase())).toEqual([
      portalA.toLowerCase(),
      portalB.toLowerCase(),
      portalC.toLowerCase(),
    ])
    expect(portalC.toLowerCase()).not.toBe(portalA.toLowerCase())
    relayers.push(
      startRelayer("historic-b", `${REGISTRY_URL}/oxide/sandbox.historic.json`, portalB),
      startRelayer("current", MANIFEST_URL, portalC),
    )

    // Reboot into the rolled world: the probe finds the real balance on the historic l2Token.
    await page.reload()
    await page.getByRole("button", { name: "Unlock with passkey" }).click()
    const modal = page.getByTestId("migration-detected-modal")
    await expect(modal).toBeVisible({ timeout: 240_000 })
    await expect(modal.getByText("Migration detected")).toBeVisible()
    const shortPortalA = `${portalA.slice(0, 6)}…${portalA.slice(-4)}`
    await expect(modal.getByText(shortPortalA, { exact: false })).toBeVisible()
    await expect(modal.getByText(/· balance/)).toBeVisible()
    await expect(modal.getByText(/unclaimed deposit|deposit\(s\) in transit/)).toBeVisible()

    // ---- Migrate: burn on A to a self-resolved B SIPA, relayers finalize + sweep, claim on B. ----
    const l1 = createPublicClient({ transport: http(L1_RPC_URL) })
    const migrateFromBlock = await l1.getBlockNumber()
    await modal.getByRole("button", { name: "Migrate" }).click()
    await expect(modal.getByRole("button", { name: "Migrating…" })).toBeVisible()
    // Finalization needs the burn proven and the claim needs the sweep's L1→L2 credit ripened;
    // both need blocks, and nothing mines on its own under --no-ticker. Success: the balance
    // residual is gone, so the action disappears while the modal stays for the still-unclaimed
    // SIPA on A.
    const mine = pacedMiner()
    await expect
      .poll(
        async () => {
          await mine()
          if (await modal.getByText(/^failed/).isVisible()) {
            return `migration failed: ${await modal.innerText()}`
          }
          return (await modal.getByRole("button", { name: /Migrat/ }).count()) === 0
            ? "done"
            : "migrating"
        },
        { ...CHAIN_READ_POLL, timeout: MIGRATE_TIMEOUT },
      )
      .toBe("done")
    await expect(modal.getByText(/· balance/)).toHaveCount(0)
    await modal.getByRole("button", { name: "Close" }).click()

    // Value continuity: the one Sweep since Migrate is the migration SIPA entering portal C; what
    // it forwarded is what the wallet shows. $85 gross less A's processor tip and C's deposit fee
    // is the floor (a funded subsidy manager can credit some back).
    const sweeps = await l1.getLogs({
      event: parseAbiItem("event Sweep(uint256 index, uint256 amount)"),
      fromBlock: migrateFromBlock,
    })
    expect(sweeps).toHaveLength(1)
    const forwarded = sweeps[0]!.args.amount!
    const depositFee = await readDepositFee(
      page,
      manifestC.deployments.at(-1).depositSIPAImplementation as string,
    )
    expect(forwarded).toBeGreaterThanOrEqual(85n * 10n ** 18n - WITHDRAW_PROCESSOR_TIP - depositFee)
    // The reload restored the Withdraw route the pre-roll burn left the app on.
    await navigateTo(page, "Home")
    await expect(page.getByText(usd(forwarded), { exact: true })).toBeVisible({ timeout: 240_000 })

    // The pre-roll withdrawal was never touched: portal A's relayer released it to the EOA.
    await expect
      .poll(() => erc20Balance(page, token, WITHDRAW_EOA), {
        timeout: 900_000,
        intervals: [5_000],
      })
      .toBeGreaterThan(0n)

    // ...and the wallet observes it: the record is stamped with portal A, so the tracker polls
    // A's `$isWithdrawalSpent` even though the live deployment is now B.
    await page.getByRole("button", { name: "Open withdrawal details" }).first().click()
    await expect(page.getByText("Paid", { exact: true })).toBeVisible({ timeout: 600_000 })
    await page.getByRole("button", { name: "Close" }).click()

    // The unclaimed SIPA on A keeps the reminder loud: a fresh boot re-detects, without a
    // Migrate action now that the balance is gone.
    await page.reload()
    await page.getByRole("button", { name: "Unlock with passkey" }).click()
    await expect(page.getByTestId("migration-detected-modal")).toBeVisible({ timeout: 240_000 })
    await expect(
      page.getByTestId("migration-detected-modal").getByRole("button", { name: "Migrate" }),
    ).toHaveCount(0)
    await page
      .getByTestId("migration-detected-modal")
      .getByRole("button", { name: "Close" })
      .click()

    // A retired entry that declares no contract versions is one this build cannot speak to: it
    // is unsupported, not a failed check, so the same residuals on A no longer open the modal.
    const original = readFileSync(MANIFEST_PATH, "utf8")
    const undeclared = JSON.parse(original)
    for (const d of undeclared.deployments) {
      if (d.portal.toLowerCase() !== portalC.toLowerCase()) delete d.contracts
    }
    writeFileSync(MANIFEST_PATH, JSON.stringify(undeclared, null, 2))
    try {
      const unsupportedLine = page.waitForEvent("console", {
        predicate: (msg) => msg.text().includes("unsupported by this build: no-declaration"),
        timeout: 240_000,
      })
      await page.reload()
      await page.getByRole("button", { name: "Unlock with passkey" }).click()
      await unsupportedLine
      await expect(page.getByText(usd(forwarded), { exact: true })).toBeVisible({
        timeout: 240_000,
      })
      await expect(page.getByTestId("migration-detected-modal")).toHaveCount(0)
    } finally {
      writeFileSync(MANIFEST_PATH, original)
    }
  } finally {
    for (const relayer of relayers) {
      if (relayer.pid) {
        try {
          process.kill(-relayer.pid, "SIGTERM")
        } catch {
          // already gone
        }
      }
    }
  }
})

/** One `oxide:sandbox:roll-portal --no-relayers`; returns the rolled manifest. The script's own
 *  relayer restart would kill the earlier roll's historic relayer, so the spec owns them all.
 *  Capped so a stall fails fast with the script's own PXE logs. */
async function rollPortal(page: import("@playwright/test").Page, name: string) {
  const path = logPath(`roll-portal-${name}.log`)
  const log = openSync(path, "w")
  try {
    execSync("pnpm oxide:sandbox:roll-portal --no-relayers", {
      cwd: BACKEND_DIR,
      stdio: ["ignore", log, log],
      env: { ...process.env, LOG_LEVEL: "info" },
      timeout: 600_000,
    })
  } catch (error) {
    // The script's output only lives in its log; surface the tail where the runner shows it.
    const tail = readFileSync(path, "utf8").split("\n").slice(-60).join("\n")
    throw new Error(`roll-portal ${name} failed: ${(error as Error).message}\n${tail}`)
  }
  return manifestV4(page)
}

function logPath(name: string): string {
  mkdirSync(LOG_DIR, { recursive: true })
  return resolve(LOG_DIR, name)
}

/** One oxide relayer (deposits + withdrawals) against the `portal` entry of `manifestUrl`, in its
 *  own process group so run.sh's `exec`'d node dies with it. */
function startRelayer(name: string, manifestUrl: string, portal: string): ChildProcess {
  const log = openSync(logPath(`relayer-${name}.log`), "w")
  return spawn("./run.sh", [], {
    cwd: RELAYER_DIR,
    detached: true,
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      OXIDE_ENV_REGISTRY_URL: manifestUrl,
      OXIDE_RELAYER_MODES: "deposits,withdrawals",
      OXIDE_PORTAL: portal,
    },
  })
}

async function manifestV4(page: import("@playwright/test").Page) {
  return (await page.request.get(MANIFEST_URL)).json()
}

/** Home balance formatting: two decimals, truncated. */
function usd(raw: bigint): string {
  const cents = raw / 10n ** 16n
  return `$${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`
}

async function ethCall(page: import("@playwright/test").Page, to: string, data: string) {
  const res = await page.request.post(L1_RPC_URL, {
    data: { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] },
  })
  const { result } = (await res.json()) as { result: string }
  return BigInt(result)
}

/** The deposit implementation's `depositFee()` — the sweep fee the relayer keeps on entry. */
function readDepositFee(page: import("@playwright/test").Page, implementation: string) {
  return ethCall(
    page,
    implementation,
    encodeFunctionData({
      abi: [
        {
          type: "function",
          name: "depositFee",
          stateMutability: "view",
          inputs: [],
          outputs: [{ type: "uint256" }],
        },
      ],
      functionName: "depositFee",
    }),
  )
}

/** `balanceOf(owner)` on the underlying ERC20, read straight off anvil. */
async function erc20Balance(
  page: import("@playwright/test").Page,
  token: string,
  owner: string,
): Promise<bigint> {
  return ethCall(page, token, "0x70a08231" + owner.slice(2).toLowerCase().padStart(64, "0"))
}
