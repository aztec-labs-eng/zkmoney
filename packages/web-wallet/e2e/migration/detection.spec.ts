import { execFileSync, execSync, spawn, type ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdirSync, openSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "@playwright/test"
import { oxideManifestEntries } from "@obsidion/core/oxide"
import {
  addVirtualAuthenticator,
  unlockIfLocked,
  forwardBrowserProblems,
  raceErrorModal,
  readAccountStorage,
} from "../support/browser"
import { CHAIN_READ_POLL, pacedMiner } from "../support/chain"
import { fundWalletBalance } from "../support/l1"
import { onboard } from "../support/onboarding"
import {
  continueToAmount,
  startExistingWithdrawal,
  navigateTo,
  pollBalance,
  waitForDepositPool,
} from "../support/wallet"

// Same-rollup rolls leave A and B in the manifest without selecting them as migration sources.
// The sandbox is consumed by the rolls; bring it up fresh before each run.
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 2_400_000)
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

test("portal roll A → B → C: unselected sources stay out of migration; A's withdrawal completes", async ({
  context,
  page,
}) => {
  test.setTimeout(Number(process.env.E2E_HARD_TIMEOUT_MS ?? FLOW_TIMEOUT + 1_200_000))
  const handle = `md${Date.now().toString(36)}`
  forwardBrowserProblems(page)
  let emptyHistoryProbes = 0
  page.on("console", (msg) => {
    if (msg.text() === "[migration] no historic deployments in manifest") emptyHistoryProbes++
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

    await waitForDepositPool(page)

    // Leave both private notes and an unfinished withdrawal on A.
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

    // Keep A's withdrawal relayer alive across both rolls.
    // No shell: `sh -c "pkill -f …"` would match its own command line and be killed first.
    try {
      execFileSync("pkill", ["-f", "oxide-relayer/dest/bin/oxide-relayer.js"], { stdio: "ignore" })
    } catch {
      // nothing to kill
    }
    const manifestB = await rollPortal(page, "a-to-b")
    const portalB = oxideManifestEntries(manifestB).at(-1)!.portal as string
    relayers.push(startRelayer("historic-a", MANIFEST_URL, portalA))
    const manifestC = await rollPortal(page, "b-to-c")
    const portalC = oxideManifestEntries(manifestC).at(-1)!.portal as string
    expect(daiDeployments(manifestC).map((d) => d.portal.toLowerCase())).toEqual([
      portalA.toLowerCase(),
      portalB.toLowerCase(),
      portalC.toLowerCase(),
    ])
    expect(portalC.toLowerCase()).not.toBe(portalA.toLowerCase())
    relayers.push(startRelayer("current", MANIFEST_URL, portalC))

    const profile = await (await page.request.get(`${REGISTRY_URL}/profiles/sandbox.json`)).json()
    expect(Object.keys(profile.versions)).toEqual([profile.current])
    expect(profile.versions[profile.current].oxide.portal.toLowerCase()).toBe(portalC.toLowerCase())
    expect(profile.shared.previousGenerationProfile ?? null).toBeNull()

    const probesBeforeReload = emptyHistoryProbes
    await page.goto("/")
    await unlockIfLocked(page, page.getByRole("button", { name: "Notifications" }), 240_000)
    // Wait for discovery before asserting that no upgrade is offered.
    await expect
      .poll(() => emptyHistoryProbes, { timeout: 240_000 })
      .toBeGreaterThan(probesBeforeReload)
    await expect(page.getByTestId("upgrade-banner")).toHaveCount(0)
    await expect(page.getByTestId("migration-detected-modal")).toHaveCount(0)
    await pollBalance(page, 240_000).toBe(0)

    // A's withdrawal completes independently of migration, even while C is active.
    const mine = pacedMiner()
    await expect
      .poll(
        async () => {
          await mine()
          return erc20Balance(page, token, WITHDRAW_EOA)
        },
        {
          timeout: 900_000,
          intervals: [5_000],
        },
      )
      .toBeGreaterThan(0n)

    await navigateTo(page, "Activity")
    await page
      .getByRole("button", { name: "Open withdrawal details" })
      .filter({ hasText: "E2E wallet" })
      .click()
    await expect(page.getByText("Paid", { exact: true })).toBeVisible({ timeout: 600_000 })
    await page.getByRole("button", { name: "Close" }).click()

    await navigateTo(page, "Home")
    await pollBalance(page, 240_000).toBe(0)
    await page.getByRole("button", { name: "Notifications" }).click()
    await expect(page.getByText("Funds on an old version")).toHaveCount(0)
    await expect(page.getByTestId("upgrade-banner")).toHaveCount(0)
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

async function ethCall(page: import("@playwright/test").Page, to: string, data: string) {
  const res = await page.request.post(L1_RPC_URL, {
    data: { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] },
  })
  const { result } = (await res.json()) as { result: string }
  return BigInt(result)
}

/** `balanceOf(owner)` on the underlying ERC20, read straight off anvil. */
async function erc20Balance(
  page: import("@playwright/test").Page,
  token: string,
  owner: string,
): Promise<bigint> {
  return ethCall(page, token, "0x70a08231" + owner.slice(2).toLowerCase().padStart(64, "0"))
}
