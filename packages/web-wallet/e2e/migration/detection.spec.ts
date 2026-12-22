import { execFileSync, execSync, spawn, type ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdirSync, openSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "../support/test"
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
  openCreatedPaylink,
  readAccountRecords,
  readWalletKey,
  walletEntries,
  writeWalletKey,
} from "../support/browser"
import { CHAIN_READ_POLL, pacedMiner } from "../support/chain"
import { fundSipaAddress, fundWalletBalance } from "../support/l1"
import { onboard } from "../support/onboarding"
import {
  continueToAmount,
  continueToReview,
  fillWithdrawalAddress,
  startExistingWithdrawal,
  navigateTo,
  pollBalance,
  waitForDepositAddress,
  waitForDepositPool,
  openCreatePaymentLink,
} from "../support/wallet"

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
const WITHDRAW_EOA = "0x" + randomBytes(20).toString("hex")
const WITHDRAW_AMOUNT = "10"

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
  page.on("console", (msg) => {
    if (msg.type() === "info" && msg.text().startsWith("[migration]")) {
      console.log(`[browser:info] ${msg.text().slice(0, 500)}`)
    }
  })
  await addVirtualAuthenticator(context, page)
  const relayers: ChildProcess[] = []

  try {
    const address = await onboard(page, handle, FLOW_TIMEOUT)

    await fundWalletBalance(page, address, FUND_AMOUNT)

    await openCreatePaymentLink(page)
    await page.getByLabel("Amount", { exact: true }).fill("5")
    await page.getByRole("button", { name: "Next" }).click()
    await page.getByRole("button", { name: "Review" }).click()
    await expect(page.getByText("Recipient", { exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Create paylink" })).toBeEnabled({
      timeout: 180_000,
    })
    await page.getByRole("button", { name: "Create paylink" }).click()
    await openCreatedPaylink(page, 600_000)

    const mineCreate = pacedMiner()
    await expect
      .poll(
        async () => {
          await mineCreate()
          const rows = await readAccountRecords<{ kind?: string; status: string }>(
            page,
            "transfers",
          )
          return rows.find((row) => row.kind === "paylink-create")?.status
        },
        { timeout: 600_000, intervals: CHAIN_READ_POLL.intervals },
      )
      .toBe("success")

    await page.getByRole("button", { name: "Close" }).click()
    await navigateTo(page, "Home")
    await pollBalance(page, 240_000).toBeGreaterThanOrEqual(95)

    await waitForDepositPool(page)
    await navigateTo(page, "Deposit")
    const sipa = await waitForDepositAddress(page)
    await navigateTo(page, "Home")

    await navigateTo(page, "Withdraw")
    const sheet = await startExistingWithdrawal(page)
    await fillWithdrawalAddress(sheet, WITHDRAW_EOA, "E2E wallet")
    await continueToAmount(sheet)
    await sheet.getByTestId("withdraw-amount").fill(WITHDRAW_AMOUNT)
    const confirm = await continueToReview(sheet)
    await expect(confirm).toBeEnabled({ timeout: 180_000 })
    await confirm.click()
    await expect
      .poll(
        async () => {
          const records = await readAccountRecords<{ phase: string }>(page, "withdrawals")
          return records[0]?.phase ?? "none"
        },
        { timeout: 300_000, intervals: [5_000] },
      )
      .toMatch(/l2_mined|awaiting_proven|finalizing_l1|done/)
    const manifestA = await servedManifest(page)
    expect(daiDeployments(manifestA)).toHaveLength(1)
    const token = daiDeployments(manifestA)[0].token as string
    const portalA = daiDeployments(manifestA)[0].portal as string

    await expect(page.getByTestId("migration-detected-modal")).toHaveCount(0)

    try {
      execFileSync("pkill", ["-f", "oxide-relayer/dist/bin/oxide-relayer.js"], { stdio: "ignore" })
    } catch {}
    await fundSipaAddress(sipa, 300_000_000_000n * 10n ** 18n)
    const storageId = await readWalletKey(page, "webwallet.storageId")
    if (storageId) {
      const deposits = await walletEntries(page, `obsidion.${storageId}.acct/sipaDeposits`)
      for (const key of Object.keys(deposits)) await writeWalletKey(page, key, null)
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

    await page.goto("/")
    const modal = page.getByTestId("migration-detected-modal")
    const banner = page.getByTestId("upgrade-banner")
    await unlockIfLocked(page, banner, 240_000)
    await banner.click({ timeout: 240_000 })
    await expect(modal).toBeVisible({ timeout: 60_000 })
    await expect(modal.getByText("Upgrade to a faster zk.money", { exact: true })).toBeVisible()
    await expect(modal.getByText(/Your balance stays safe/)).toBeVisible()
    await expect(modal.getByText(/unclaimed deposit|in transit/)).toBeVisible()
    await expect(modal).toContainText(/You'll receive\s*~\$\d/, { timeout: 60_000 })
    const quoted = Number(
      (await modal.textContent())!.match(/You'll receive\s*~\$([\d,.]+)/)![1]!.replace(/,/g, ""),
    )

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

    await expect
      .poll(() => erc20Balance(page, token, WITHDRAW_EOA), {
        timeout: 900_000,
        intervals: [5_000],
      })
      .toBeGreaterThan(0n)

    await navigateTo(page, "Activity")
    await page
      .getByRole("button", { name: "Open withdrawal details" })
      .filter({ hasText: "E2E wallet" })
      .click()
    await expect(page.getByText("Paid", { exact: true })).toBeVisible({ timeout: 600_000 })
    await page.getByRole("button", { name: "Close" }).click()

    await page.reload()
    await unlockIfLocked(page, page.getByRole("button", { name: "Notifications" }), 240_000)
    await page.getByRole("button", { name: "Notifications" }).click()
    await expect(page.getByText("Money on an old version")).toBeVisible({ timeout: 240_000 })
    await expect(page.getByTestId("migration-detected-modal")).toHaveCount(0)
  } finally {
    for (const relayer of relayers) {
      if (relayer.pid) {
        try {
          process.kill(-relayer.pid, "SIGTERM")
        } catch {}
      }
    }
  }
})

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
    const tail = readFileSync(path, "utf8").split("\n").slice(-60).join("\n")
    throw new Error(`roll-portal ${name} failed: ${(error as Error).message}\n${tail}`)
  }
  return servedManifest(page)
}

function logPath(name: string): string {
  mkdirSync(LOG_DIR, { recursive: true })
  return resolve(LOG_DIR, name)
}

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

function daiDeployments(manifest: unknown) {
  return (
    oxideManifestEntries(manifest) as { portal: string; token: string; feeToken?: string }[]
  ).filter((d) => d.token.toLowerCase() === d.feeToken?.toLowerCase())
}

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

async function erc20Balance(
  page: import("@playwright/test").Page,
  token: string,
  owner: string,
): Promise<bigint> {
  return ethCall(page, token, "0x70a08231" + owner.slice(2).toLowerCase().padStart(64, "0"))
}
