import { execFileSync, execSync, spawn, type ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdirSync, openSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "@playwright/test"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { oxideManifestEntries } from "@obsidion/core/oxide"
import {
  createPublicClient,
  decodeFunctionResult,
  encodeFunctionData,
  http,
  parseAbiItem,
} from "viem"
import {
  addVirtualAuthenticator,
  unlockIfLocked,
  forwardBrowserProblems,
  raceErrorModal,
  readAccountStorage,
  readWalletKey,
  writeWalletKey,
} from "../support/browser"
import { CHAIN_READ_POLL, pacedMiner } from "../support/chain"
import { fundSipaAddress, fundWalletBalance } from "../support/l1"
import { onboard } from "../support/onboarding"
import {
  continueToAmount,
  startExistingWithdrawal,
  navigateTo,
  pollBalance,
  waitForDepositAddress,
  waitForDepositPool,
} from "../support/wallet"

// Same-rollup portal migration, end to end in the browser against REAL rolls of the sandbox
// deployment (`oxide:sandbox:roll-portal`): onboard + fund on deployment A, leave value in every
// shape the residual probe looks for, roll A → B → C, then drive the upgrade dialog's Upgrade now
// and watch the balance land on C — funds stranded two deployments back, not one.
//
// Residuals left on A before the roll:
//   - a private balance (the stored-unclaimed-deposit rail + one $5 link create to redeem it);
//   - a SIPA published and funded on L1 with no wallet deposit record — the relayer sweeps it
//     into A, but the app reboots into B seconds later and never claims it, so SIPA-event +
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
const SANDBOX_ENV_DIR = resolve(REPO_ROOT, "packages/tooling/sandbox-env")
const RELAYER_DIR = resolve(SANDBOX_ENV_DIR, "oxide-relayer")
const LOG_DIR = resolve(REPO_ROOT, "packages/web-wallet/test-results/migration-relayers")
const FUND_AMOUNT = 100n * 10n ** 18n
const REGISTRY_URL = "http://localhost:8083"
const MANIFEST_URL = `${REGISTRY_URL}/oxide/sandbox.json`
const L1_RPC_URL = "http://localhost:8545"
/** Unrelated EOA receiving the pre-roll withdrawal; fresh per run so a reused chain cannot leak
 *  an earlier run's release into the balance checks. */
const WITHDRAW_EOA = "0x" + randomBytes(20).toString("hex")
const WITHDRAW_AMOUNT = "10"
// WithdrawalStore key, under the account-scoped namespace.
const WITHDRAWALS_KEY = "@obsidion/withdrawals/records"

// Actions default to no timeout; a missing control must fail, not hang the 1h flow.
test.use({ actionTimeout: 120_000 })

test("portal roll A → B → C: Home offers A's residuals, Upgrade now moves the balance to C", async ({
  context,
  page,
}) => {
  test.fixme(
    true,
    "a same-rollup roll selects no upgrade source since #2938; re-enable with ZKM-1618",
  )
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
    await expect(page.getByText("Recipient", { exact: true })).toBeVisible()
    // The CTA reads "Connecting…" until the background TEE signer connect lands; bound that wait.
    await expect(page.getByRole("button", { name: "Create paylink" })).toBeEnabled({
      timeout: 180_000,
    })
    await page.getByRole("button", { name: "Create paylink" }).click()
    await raceErrorModal(page, "Date created", 600_000)

    // The share screen hands off before the create mines, and the redeemed deposit can already
    // satisfy the balance check below. Wait for the create's receipt-backed success so the
    // withdrawal cannot race it and collide on a nullifier.
    const mineCreate = pacedMiner()
    await expect
      .poll(
        async () => {
          await mineCreate()
          const rows = await readAccountStorage<Array<{ kind?: string; status: string }>>(
            page,
            "obsidion_transactions",
          )
          return rows?.find((row) => row.kind === "paylink-create")?.status
        },
        { timeout: 600_000, intervals: CHAIN_READ_POLL.intervals },
      )
      .toBe("success")

    // Balance lands as real notes: $100 deposit − $5 escrowed, plus the registration deposit's
    // remainder whenever its sweep credits — so assert the redemption landed (≥ $95), not a
    // fixed figure. The hero balance is the only bare $N.NN element on Home.
    await page.getByRole("button", { name: "Close" }).click()
    await navigateTo(page, "Home")
    await pollBalance(page, 240_000).toBeGreaterThanOrEqual(95)

    // Publish a genuine SIPA on A, then fund it directly on L1. The wallet's own deposit record
    // is dropped afterwards: the historic probe must rediscover the identity from the retired
    // `SIPA` event alone.
    await waitForDepositPool(page)
    await navigateTo(page, "Deposit")
    const sipa = await waitForDepositAddress(page)
    await navigateTo(page, "Home")

    // Burn a withdrawal on A right before the roll. $95 − $10 leaves $85 on A to migrate.
    await navigateTo(page, "Withdraw")
    const sheet = await startExistingWithdrawal(page)
    await sheet.getByLabel("Address", { exact: true }).fill(WITHDRAW_EOA)
    await sheet.getByRole("button", { name: "New address" }).click()
    await sheet.getByPlaceholder("e.g. Rainbow").fill("E2E wallet")
    await continueToAmount(page, sheet)
    await page.getByRole("textbox", { name: "Amount" }).fill(WITHDRAW_AMOUNT)
    await page.getByRole("button", { name: "Review" }).click()
    // The CTA reads "Connecting…" until the TEE signer connect lands; bound that wait.
    await expect(page.getByRole("button", { name: "Confirm withdrawal" })).toBeEnabled({
      timeout: 180_000,
    })
    await page.getByRole("button", { name: "Confirm withdrawal" }).click()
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
    const manifestA = await servedManifest(page)
    expect(daiDeployments(manifestA)).toHaveLength(1)
    const token = daiDeployments(manifestA)[0].token as string
    const portalA = daiDeployments(manifestA)[0].portal as string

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
    // cannot claim it on A, and the historic relayer defers it (portal A is out of the shared
    // resolver's scope once it points at the rolled portal). It stays an in-transit residual.
    // Above the deposit-fee floor, in token units, as a real deposit would be.
    await fundSipaAddress(sipa, 300_000_000_000n * 10n ** 18n)
    // Drop the wallet's own record so the probe's rediscovery runs from the `SIPA` event + L1
    // alone.
    const storageId = await readWalletKey(page, "webwallet.storageId")
    if (storageId) {
      await writeWalletKey(page, `obsidion.${storageId}.@obsidion/sipa-deposits/records`, null)
    }
    const manifestB = await rollPortal(page, "a-to-b")
    const portalB = oxideManifestEntries(manifestB).at(-1)!.portal as string
    relayers.push(
      startRelayer("historic-a", `${REGISTRY_URL}/oxide/sandbox.historic.json`, portalA),
    )
    const manifestC = await rollPortal(page, "b-to-c")
    const portalC = oxideManifestEntries(manifestC).at(-1)!.portal as string
    expect(daiDeployments(manifestC).map((d) => d.portal.toLowerCase())).toEqual([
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
    // Home's banner offers the upgrade; a reload would keep the route the test is on.
    await page.goto("/")
    const modal = page.getByTestId("migration-detected-modal")
    const banner = page.getByTestId("upgrade-banner")
    await unlockIfLocked(page, banner, 240_000)
    // Home offers the upgrade; the dialog opens only from the banner.
    await banner.click({ timeout: 240_000 })
    await expect(modal).toBeVisible({ timeout: 60_000 })
    await expect(modal.getByText("Upgrade to a faster zk.money", { exact: true })).toBeVisible()
    await expect(modal.getByText(/Your balance stays safe/)).toBeVisible()
    await expect(modal.getByText(/unclaimed deposit|in transit/)).toBeVisible()
    // The prompt prices the move off both deployments; the sweep below must bring at least that.
    await expect(modal).toContainText(/You'll receive\s*~\$\d/, { timeout: 60_000 })
    const quoted = Number(
      (await modal.textContent())!.match(/You'll receive\s*~\$([\d,.]+)/)![1]!.replace(/,/g, ""),
    )

    // ---- Upgrade now: publish a self-resolved C SIPA, then burn on A to it. The burn waits for
    // the publish to be included, and the modal hands off at the passkey; the withdrawal row
    // follows the exit, and the deposit rail sweeps and claims the arrival. Every step needs
    // blocks, and nothing mines on its own under --no-ticker. ----
    const l1 = createPublicClient({ transport: http(L1_RPC_URL) })
    const migrateFromBlock = await l1.getBlockNumber()
    const mine = pacedMiner()
    await modal.getByRole("button", { name: "Upgrade now" }).click()
    await expect(modal.getByText("Publishing your new address")).toBeVisible({ timeout: 240_000 })
    await expect
      .poll(
        async () => {
          await mine()
          return modal.isHidden()
        },
        { ...CHAIN_READ_POLL, timeout: 600_000 },
      )
      .toBe(true)
    const sweepEvent = parseAbiItem("event Sweep(uint256 index, uint256 amount)")
    await expect
      .poll(
        async () => {
          await mine()
          return (await l1.getLogs({ event: sweepEvent, fromBlock: migrateFromBlock })).length
        },
        { ...CHAIN_READ_POLL, timeout: MIGRATE_TIMEOUT },
      )
      .toBeGreaterThan(0)

    // Value continuity: the one Sweep since Upgrade now is the migration SIPA entering portal C;
    // what it credited is what the wallet shows. $85 gross less A's relayer tip, then C's deposit
    // fee, is the floor (a funded subsidy manager can credit some back), and it is what the prompt
    // quoted.
    const sweeps = await l1.getLogs({ event: sweepEvent, fromBlock: migrateFromBlock })
    expect(sweeps).toHaveLength(1)
    const forwarded = sweeps[0]!.args.amount!
    const entryC = oxideManifestEntries(manifestC).at(-1)!
    const depositFee = await readDepositFee(
      page,
      entryC.forwardingTable as string,
      entryC.token as string,
    )
    expect(forwarded).toBeGreaterThanOrEqual(85n * 10n ** 18n - WITHDRAW_RELAYER_TIP - depositFee)
    expect(Number(forwarded / 10n ** 16n) / 100).toBeGreaterThanOrEqual(quoted - 0.01)
    // The deposit rail claims the arrival once its L1→L2 message ripens, which also needs blocks.
    await navigateTo(page, "Home")
    await expect
      .poll(
        async () => {
          await mine()
          return page.getByText(usd(forwarded), { exact: true }).isVisible()
        },
        { ...CHAIN_READ_POLL, timeout: MIGRATE_TIMEOUT },
      )
      .toBe(true)

    // The pre-roll withdrawal was never touched: portal A's relayer released it to the EOA.
    await expect
      .poll(() => erc20Balance(page, token, WITHDRAW_EOA), {
        timeout: 900_000,
        intervals: [5_000],
      })
      .toBeGreaterThan(0n)

    // ...and the wallet observes it: the record is stamped with portal A, so the tracker polls
    // A's `$isWithdrawalSpent` even though the live deployment is now C. Picked by its recipient:
    // the migration's exit row shares the label until its release. On the full feed, since the
    // Home widget holds only the newest three rows and the SIPA funded after this burn is one.
    await navigateTo(page, "Activity")
    await page
      .getByRole("button", { name: "Open withdrawal details" })
      .filter({ hasText: "E2E wallet" })
      .click()
    await expect(page.getByText("Paid", { exact: true })).toBeVisible({ timeout: 600_000 })
    await page.getByRole("button", { name: "Close" }).click()

    // The unclaimed SIPA on A is still detected on a fresh boot, but with nothing to move it is a
    // notification, not a modal.
    await page.reload()
    await unlockIfLocked(page, page.getByRole("button", { name: "Notifications" }), 240_000)
    await page.getByRole("button", { name: "Notifications" }).click()
    await expect(page.getByText("Funds on an old version")).toBeVisible({ timeout: 240_000 })
    await expect(page.getByTestId("migration-detected-modal")).toHaveCount(0)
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
      cwd: SANDBOX_ENV_DIR,
      stdio: ["ignore", log, log],
      env: { ...process.env, LOG_LEVEL: "info" },
      timeout: 600_000,
    })
  } catch (error) {
    // The script's output only lives in its log; surface the tail where the runner shows it.
    const tail = readFileSync(path, "utf8").split("\n").slice(-60).join("\n")
    throw new Error(`roll-portal ${name} failed: ${(error as Error).message}\n${tail}`)
  }
  return servedManifest(page)
}

function logPath(name: string): string {
  mkdirSync(LOG_DIR, { recursive: true })
  return resolve(LOG_DIR, name)
}

/** One oxide relayer (L1 operations, which complete withdrawals) against the `portal` entry of `manifestUrl`, in its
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
      OXIDE_RELAYER_MODES: "l1-operations",
      OXIDE_PORTAL: portal,
    },
  })
}

async function servedManifest(page: import("@playwright/test").Page) {
  return (await page.request.get(MANIFEST_URL)).json()
}

/** The DAI deployments, oldest first: each deployment's fee-token bridge, beside which the sandbox lists Sky savings. */
function daiDeployments(manifest: unknown) {
  return (
    oxideManifestEntries(manifest) as { portal: string; token: string; feeToken?: string }[]
  ).filter((d) => d.token.toLowerCase() === d.feeToken?.toLowerCase())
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

/** The table's deposit row fee for `token` — what the sweep keeps on entry. */
async function readDepositFee(
  page: import("@playwright/test").Page,
  forwardingTable: string,
  token: string,
) {
  const res = await page.request.post(L1_RPC_URL, {
    data: {
      jsonrpc: "2.0",
      id: 1,
      method: "eth_call",
      params: [
        {
          to: forwardingTable,
          data: encodeFunctionData({
            abi: [ROW_FOR],
            functionName: "rowFor",
            args: [token as `0x${string}`, 1],
          }),
        },
        "latest",
      ],
    },
  })
  const { result } = (await res.json()) as { result: `0x${string}` }
  const [, , beneficiaryFee, sweepTip] = decodeFunctionResult({
    abi: [ROW_FOR],
    functionName: "rowFor",
    data: result,
  })
  return beneficiaryFee + sweepTip
}

const ROW_FOR = parseAbiItem(
  "function rowFor(address token, uint8 intent) view returns (address portal, address beneficiary, uint128 beneficiaryFee, uint128 sweepTip)",
)

/** `balanceOf(owner)` on the underlying ERC20, read straight off anvil. */
async function erc20Balance(
  page: import("@playwright/test").Page,
  token: string,
  owner: string,
): Promise<bigint> {
  return ethCall(page, token, "0x70a08231" + owner.slice(2).toLowerCase().padStart(64, "0"))
}
