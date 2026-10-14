// Manual QA, not scheduled in CI: runbook §6c end to end, the operator's cutover to a second
// rollup and then the browser flow a user goes through. Needs real refund circuits (§2b step 3)
// and a fresh `pnpm sandbox:down --wipe && pnpm sandbox:up --no-ticker`. Run it with
// `pnpm test:e2e:qa:two-rollup`.
import { execSync, spawn, type ChildProcess } from "node:child_process"
import { mkdirSync, openSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test, type Page } from "@playwright/test"
import { createPublicClient, http, parseAbiItem, type Address, type PublicClient } from "viem"
import {
  addVirtualAuthenticator,
  assertionCount,
  forwardBrowserProblems,
  raceErrorModal,
  readAccountStorage,
  signInPrompt,
  unlockIfLocked,
} from "../support/browser"
import { CHAIN_READ_POLL, mineBlocks, pacedMiner } from "../support/chain"
import { fundWalletBalance } from "../support/l1"
import { onboard } from "../support/onboarding"
import { navigateTo, pollBalance } from "../support/wallet"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
const SANDBOX_ENV_DIR = resolve(REPO_ROOT, "packages/tooling/sandbox-env")
const LOG_DIR = resolve(REPO_ROOT, "packages/web-wallet/test-results/frozen-two-rollup-qa")
const MANIFEST_URL = "http://localhost:8083/oxide/sandbox.json"
const SOURCE_NODE = "http://localhost:8080"
const DESTINATION_NODE = "http://localhost:8081"
const DESTINATION_ADMIN = "http://localhost:8881"
const FUND_AMOUNT = 100n * 10n ** 18n
const L1_RPC = "http://127.0.0.1:8545"
const HISTORIC_MANIFEST = resolve(
  REPO_ROOT,
  "packages/backend/config-service/generated/oxide/sandbox.historic.json",
)
/** `IExecutor.Flow.FrozenDepositRefund`. */
const FROZEN_DEPOSIT_REFUND = 2
/** `IExecutor.Flow.UnprocessedDepositRefund`. */
const UNPROCESSED_DEPOSIT_REFUND = 3
const SWEEP_EVENT = parseAbiItem("event Sweep(uint256 index, uint256 amount)")

test.use({ actionTimeout: 120_000 })

test("frozen portal A on rollup 1 → B on rollup 2", async ({ context, page }) => {
  test.setTimeout(6_000_000)
  const handle = `fr${Date.now().toString(36)}`
  forwardBrowserProblems(page)
  const t0 = Date.now()
  const stamp = (msg: string) =>
    console.log(`[qa +${Math.round((Date.now() - t0) / 1000)}s] ${msg}`)
  page.on("console", (msg) => {
    const text = msg.text()
    if (/\[migration\]|refund|Refund|frozen|Frozen|metadata|source|retired/i.test(text))
      console.log(`[browser:${msg.type()}] ${text.slice(0, 400)}`)
  })
  const authenticator = await addVirtualAuthenticator(context, page)
  const l1 = createPublicClient({ transport: http(L1_RPC) })
  const children: ChildProcess[] = []
  try {
    // Runbook §6b steps 2–3: onboard, fund, and spend through a $20 link so the change is a note.
    const address = await onboard(page, handle, 2_400_000)
    stamp(`onboarded ${address}`)
    await fundWalletBalance(page, address, FUND_AMOUNT)
    stamp("funded")
    await page.getByRole("button", { name: "Create payment link" }).click()
    await page.getByLabel("Amount", { exact: true }).fill("20")
    await page.getByRole("button", { name: "Next" }).click()
    await page.getByRole("button", { name: "Confirm" }).click()
    await expect(page.getByRole("button", { name: "Create paylink" })).toBeEnabled({
      timeout: 180_000,
    })
    await page.getByRole("button", { name: "Create paylink" }).click()
    await raceErrorModal(page, "Date created", 600_000)
    const mineSource = pacedMiner()
    await expect
      .poll(
        async () => {
          await mineSource()
          const rows = await readAccountStorage<Array<{ kind?: string; status: string }>>(
            page,
            "obsidion_transactions",
          )
          return rows?.find((row) => row.kind === "paylink-create")?.status
        },
        { timeout: 600_000, intervals: CHAIN_READ_POLL.intervals },
      )
      .toBe("success")
    await page.getByRole("button", { name: "Close" }).click()
    await navigateTo(page, "Home")
    await pollBalance(page, 240_000).toBeGreaterThanOrEqual(80)
    stamp("notes materialized on A")
    // An ordinary SIPA deposit nothing spends before the freeze: it refunds as a frozen deposit.
    run("fund-sipa", `pnpm oxide:sandbox:fund-sipa --tag ${handle} --amount 10`, {
      AZTEC_NODE_URL: SOURCE_NODE,
    })
    const fundedSipa = sipaFunded("fund-sipa")
    stamp(`unspent deposit swept on A from ${fundedSipa}`)
    // Runbook §6c step 2: a second deposit swept after A's last block, frozen unprocessed below. It
    // goes in before the cutover, which moves the tag and the resolver's SIPA watcher to B.
    const fundedAt = await l1.getBlockNumber()
    run(
      "fund-sipa-unprocessed",
      `pnpm oxide:sandbox:fund-sipa --tag ${handle} --amount 10 --skipBlockAdvance`,
      { AZTEC_NODE_URL: SOURCE_NODE },
    )
    const unprocessedSweep = await waitForSweep(
      l1,
      sipaFunded("fund-sipa-unprocessed"),
      fundedAt,
      stamp,
    )
    stamp(`second deposit swept on A in L1 tx ${unprocessedSweep.transactionHash}`)

    // Runbook §6c steps 3–6, as an operator runs them.
    children.push(
      spawnLogged("destination", resolve(SANDBOX_ENV_DIR, "scripts/destinationRollup.sh"), [], {}),
    )
    await waitForNode(DESTINATION_NODE, 300_000)
    stamp("destination rollup up")
    run("roll-portal", "pnpm oxide:sandbox:roll-portal", {
      OXIDE_SANDBOX_METADATA_MIGRATION: "1",
      AZTEC_NODE_URL: DESTINATION_NODE,
      AZTEC_NODE_ADMIN_URL: DESTINATION_ADMIN,
    })
    const manifest = await (await page.request.get(MANIFEST_URL)).json()
    const portalB = manifest.deployments.at(-1).portal as string
    expect(manifest.deployments.at(-1).updateMetadataSIPAImplementation).toBeTruthy()
    const profile = await (
      await page.request.get("http://localhost:8083/profiles/sandbox.json")
    ).json()
    expect(Object.keys(profile.versions).length).toBe(2)
    expect(profile.versions[profile.current].nodeUrl).toBe(DESTINATION_NODE)
    stamp(`rolled to ${portalB} on rollup 2`)
    run(
      "freeze-portal",
      `pnpm oxide:sandbox:freeze-portal --unprocessed-after ${unprocessedSweep.transactionHash}`,
      { AZTEC_NODE_URL: SOURCE_NODE },
    )
    expect(readFileSync(logPath("freeze-portal.log"), "utf8")).toMatch(
      /is unprocessed at the freeze archive/,
    )
    stamp("froze A with the second deposit unprocessed")
    children.push(
      spawnLogged("drive-blocks", "pnpm", ["sandbox:drive-blocks"], {
        AZTEC_NODE_URL: DESTINATION_NODE,
      }),
    )

    // The user comes back to the wallet, which now boots rollup 2 with no session there. Its wallet
    // database asks about analytics again once the account signs in.
    await page.addLocatorHandler(page.getByRole("heading", { name: "Help improve zk.money" }), () =>
      page.getByRole("button", { name: "No thanks" }).click(),
    )
    await page.goto("/")
    const modal = page.getByTestId("migration-detected-modal")
    const logIn = page.getByRole("button", { name: "Log in" })
    await expect(signInPrompt(page).or(logIn).or(modal).first()).toBeVisible({ timeout: 600_000 })
    stamp(`landed signed out at ${new URL(page.url()).pathname}`)
    await page.screenshot({ path: logPath("signed-out.png") })
    if (await logIn.isVisible()) await logIn.click()
    const before = await assertionCount(authenticator)
    // The tag still resolves on rollup 1, so Login pins its passkey.
    const field = page.getByTestId("sign-in-start").getByRole("textbox", { name: "Your tag" })
    await field.fill(handle)
    const login = page.getByTestId("sign-in-login")
    await expect(login).toBeEnabled({ timeout: 180_000 })
    await expect(page.getByTestId("by-tag-staleRollup")).toHaveCount(0)
    await login.click()
    await approveAgainIfAsked(page, modal, stamp)
    await expect(modal).toBeVisible({ timeout: 600_000 })
    stamp(
      `signed in with ${
        (await assertionCount(authenticator)) - before
      } passkey prompt(s); migration prompt shown`,
    )
    console.log(`[qa] modal: ${(await modal.textContent())?.replace(/\s+/g, " ").slice(0, 600)}`)
    await page.screenshot({ path: logPath("modal-before.png") })

    const migrateStart = Date.now()
    const promptsBefore = await assertionCount(authenticator)
    await modal.getByRole("button", { name: "Move funds" }).click()
    stamp("clicked Move funds")
    let lastNote = ""
    await expect
      .poll(
        async () => {
          if (await modal.isHidden()) return "hidden"
          const alert = modal.getByRole("alert")
          if (await alert.count()) return `alert: ${await alert.first().textContent()}`
          const note = (await modal.locator(".ww-migration__note").allTextContents()).join(" | ")
          if (note !== lastNote) {
            lastNote = note
            stamp(`modal: ${note.slice(0, 300)}`)
          }
          const record = await readAccountStorage<Record<string, unknown>>(
            page,
            "metadata-migration",
          )
          return (record as { phase?: string } | undefined)?.phase ?? "running"
        },
        { timeout: 3_000_000, intervals: [5_000] },
      )
      .toMatch(/hidden|done|alert/)
    stamp(
      `migration settled in ${Math.round((Date.now() - migrateStart) / 1000)}s with ${
        (await assertionCount(authenticator)) - promptsBefore
      } passkey prompt(s)`,
    )
    await page.screenshot({ path: logPath("modal-after.png") })
    console.log(
      `[qa] final modal: ${(await modal.textContent().catch(() => ""))
        ?.replace(/\s+/g, " ")
        .slice(0, 600)}`,
    )

    await navigateTo(page, "Home")
    // The notes, about $80, and the two $10 deposits, less the tips and fees.
    await pollBalance(page, 1_200_000).toBeGreaterThan(79)
    stamp("balance on B")
    const portalA = JSON.parse(readFileSync(HISTORIC_MANIFEST, "utf8")).deployments[0]
      .portal as Address
    const [sweep] = await sweeps(l1, fundedSipa)
    const refunds = async (flow: number) =>
      (
        await l1.getLogs({
          address: portalA,
          event: parseAbiItem(
            "event WithdrawalOrRefund(uint8 indexed flow, bytes32 indexed nullifier, address indexed executor, uint256 executionAmount)",
          ),
          args: { flow },
          fromBlock: 0n,
        })
      ).map((log) => log.args.executionAmount)
    const frozenRefunds = await refunds(FROZEN_DEPOSIT_REFUND)
    const unprocessedRefunds = await refunds(UNPROCESSED_DEPOSIT_REFUND)
    stamp(`frozen-deposit refunds on A: ${frozenRefunds.join(", ")}`)
    stamp(`unprocessed-deposit refunds on A: ${unprocessedRefunds.join(", ")}`)
    // The portal refunds each deposit's credited amount, which its sweep logged.
    expect(frozenRefunds).toContain(sweep!.args.amount)
    expect(unprocessedRefunds).toEqual([unprocessedSweep.args.amount])

    await page.reload()
    await unlockIfLocked(page, page.getByRole("button", { name: "Notifications" }), 240_000)
    await page.waitForTimeout(60_000)
    await expect(page.getByTestId("migration-detected-modal")).toHaveCount(0)
    // The open link may stay on A; no deposit or balance does.
    const notices = JSON.stringify(
      await readAccountStorage(page, "@obsidion/app-notifications/records"),
    )
    expect(notices).not.toMatch(
      /unclaimed deposit|too small to move|waiting on the old network|on a frozen version/,
    )
    stamp("no prompt after reload")
  } finally {
    for (const child of children) {
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGTERM")
        } catch {
          // already gone
        }
      }
    }
  }
})

function sipaFunded(run: string): Address {
  const sipa = readFileSync(logPath(`${run}.log`), "utf8").match(/sipa:\s+(0x[0-9a-fA-F]{40})/)?.[1]
  if (!sipa) throw new Error(`${run} printed no SIPA address`)
  return sipa as Address
}

async function sweeps(l1: PublicClient, sipa: Address, fromBlock = 0n) {
  return l1.getLogs({ address: sipa, event: SWEEP_EVENT, fromBlock })
}

/**
 * Waits for the relayer to sweep the SIPA after `after`. An L2 block mined after the sweep could
 * start absorbing it, so a block is mined only while the sweep is still missing.
 */
async function waitForSweep(
  l1: PublicClient,
  sipa: Address,
  after: bigint,
  stamp: (msg: string) => void,
) {
  const end = Date.now() + 300_000
  for (let polls = 1; Date.now() < end; polls++) {
    const [found] = await sweeps(l1, sipa, after + 1n)
    if (found) return found
    if (polls % 6 === 0) {
      stamp("no sweep yet; mining an L2 block on A")
      await mineBlocks(1)
    }
    await new Promise((done) => setTimeout(done, 5_000))
  }
  throw new Error(`${sipa} was not swept after L1 block ${after}`)
}

/** A sign-in that could not read the passkey's key from L1 asks for it again; a user taps on. */
async function approveAgainIfAsked(
  page: Page,
  landed: ReturnType<Page["getByTestId"]>,
  stamp: (msg: string) => void,
) {
  const again = page.getByTestId("approve-again")
  await expect(landed.or(again).first()).toBeVisible({ timeout: 600_000 })
  if (await again.isVisible()) {
    stamp("sign-in asked for the passkey a second time")
    await page.getByTestId("approve-again-continue").click()
  }
}

function run(name: string, command: string, env: Record<string, string>): void {
  const log = logPath(`${name}.log`)
  const fd = openSync(log, "w")
  try {
    execSync(command, {
      cwd: SANDBOX_ENV_DIR,
      stdio: ["ignore", fd, fd],
      env: { ...process.env, LOG_LEVEL: "info", ...env },
      timeout: 1_800_000,
    })
  } catch (error) {
    throw new Error(`${name} failed: ${(error as Error).message}\n${tail(log, 80)}`)
  }
}

function logPath(name: string): string {
  mkdirSync(LOG_DIR, { recursive: true })
  return resolve(LOG_DIR, name)
}

function tail(path: string, lines: number): string {
  return readFileSync(path, "utf8").split("\n").slice(-lines).join("\n")
}

function spawnLogged(
  name: string,
  cmd: string,
  args: string[],
  env: Record<string, string>,
): ChildProcess {
  const log = openSync(logPath(`${name}.log`), "w")
  return spawn(cmd, args, {
    cwd: SANDBOX_ENV_DIR,
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, ...env },
  })
}

async function waitForNode(url: string, timeoutMs: number): Promise<void> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "node_getNodeInfo", params: [] }),
      })
      if ((await res.text()).includes("l1ContractAddresses")) return
    } catch {
      // not up yet
    }
    await new Promise((done) => setTimeout(done, 3_000))
  }
  throw new Error(`${url} did not come up`)
}
