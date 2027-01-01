// Manual QA, not scheduled in CI: runbook §6c end to end, the operator's cutover to a second
// rollup and then the browser flow a user goes through. Needs real refund circuits (§2b step 3)
// and a fresh `pnpm sandbox:down --wipe && pnpm sandbox:up --no-ticker`. Run it with
// `pnpm test:e2e:qa:two-rollup`; `QA_PAUSE=1` runs headed and pauses before teardown, both
// accounts' browsers still open, for a manual pass.
import { bridgeUnderlying, oxideManifestEntries } from "@obsidion/core/oxide"
import { spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, openSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { BrowserContext, Locator } from "@playwright/test"
import {
  createPublicClient,
  erc20Abi,
  formatUnits,
  http,
  parseAbiItem,
  parseEventLogs,
  type Address,
  type PublicClient,
} from "viem"
import {
  addVirtualAuthenticator,
  assertionCount,
  forwardBrowserProblems,
  openCreatedPaylink,
  bellEntries,
  readAccountRecords,
  readWalletKey,
  storedRecords,
  unlockIfLocked,
  walletEntries,
} from "../support/browser"
import { devices, expect, test, type Page } from "../support/test"
import { CHAIN_READ_POLL, mineBlocks, pacedMiner, warpChainByDay } from "../support/chain"
import {
  connectInjectedWallet,
  fundSipaAddress,
  fundWalletBalance,
  injectWallet,
  signedRegistrationFloor,
} from "../support/l1"
import {
  onboard,
  passkeyNameHint,
  pendingRegistrationRecord,
  storedRegistrationTerms,
} from "../support/onboarding"
import {
  navigateTo,
  pollBalance,
  recoverFromSettings,
  sendToTag,
  startExistingWithdrawal,
  waitForDepositAddress,
  walletBalance,
  openCreatePaymentLink,
} from "../support/wallet"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
const SANDBOX_ENV_DIR = resolve(REPO_ROOT, "packages/tooling/sandbox-env")
const LOG_DIR = resolve(REPO_ROOT, "packages/web-wallet/test-results/frozen-two-rollup-qa")
const MANIFEST_URL = "http://localhost:8083/oxide/sandbox.json"
const SOURCE_NODE = "http://localhost:8080"
const DESTINATION_NODE = "http://localhost:8081"
const DESTINATION_ADMIN = "http://localhost:8881"
const FUND_AMOUNT = 100n * 10n ** 18n
const LINK_AMOUNT = 20n * 10n ** 18n
/** What the tiny deposit leaves on A: less than a relayed refund moves (`MINIMUM_RELAYED_REFUND`). */
const TINY_AMOUNT = 10n ** 14n
/** What the hand-swept registration leaves on A, over its floor. */
const STUCK_REMAINDER = 10n * 10n ** 18n
/** The plain deposit no `SIPA` event announces, which Settings refunds. */
const STRANDED_AMOUNT = 5n * 10n ** 18n
/** Anvil dev account 8: the pasted address the Settings refund pays. */
const PASTED_RECIPIENT = "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f"
const L1_RPC = "http://127.0.0.1:8545"
const HISTORIC_MANIFEST = resolve(
  REPO_ROOT,
  "packages/backend/config-service/generated/oxide/sandbox.historic.json",
)
/** `IExecutor.Flow.FrozenNotesRefund`. */
const FROZEN_NOTES_REFUND = 1
/** `IExecutor.Flow.FrozenDepositsRefund`. */
const FROZEN_DEPOSIT_REFUND = 2
/** `IExecutor.Flow.UnprocessedDepositRefund`. */
const UNPROCESSED_DEPOSIT_REFUND = 3
const SWEEP_EVENT = parseAbiItem("event Sweep(uint256 index, uint256 amount)")
const DEPOSIT_EVENT = parseAbiItem(
  "event Deposit(bytes32 indexed recipientCommitment, uint256 amount, bytes32 key, uint256 index)",
)
const REFUND_EVENT = parseAbiItem(
  "event WithdrawalOrRefund(uint8 indexed flow, bytes32 indexed nullifier, address indexed executor, uint256 executionAmount)",
)
const MIGRATED_EVENT = parseAbiItem(
  "event Migrated(uint8 flow, bytes32 indexed recipientCommitment, uint256 migrated, address tipRecipient, uint256 relayerTip)",
)
const byPosition = (
  a: { blockNumber: bigint; logIndex: number },
  b: { blockNumber: bigint; logIndex: number },
) =>
  a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1

test.use({ actionTimeout: 120_000, headless: !process.env.QA_PAUSE })

test("frozen portal A on rollup 1 → B on rollup 2", async ({ baseURL, browser, context, page }) => {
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
  const contexts: BrowserContext[] = []
  const stops: Array<() => void> = []
  const analyticsPrompts: Page[] = []
  try {
    // Runbook §6b steps 2–3: onboard, fund, and spend through a $20 link so the change is a note.
    const address = await onboard(page, handle, 2_400_000)
    stamp(`onboarded ${address}`)
    await fundWalletBalance(page, address, FUND_AMOUNT)
    stamp("funded")
    await createPaylink(page, formatUnits(LINK_AMOUNT, 18))
    await pollBalance(page, 240_000).toBeGreaterThanOrEqual(80)
    // Read once the link's $20 has left the balance.
    await pollBalance(page, 240_000).toBeLessThan(Number(formatUnits(FUND_AMOUNT, 18)))
    const notesOnA = await walletBalance(page)
    stamp(`notes materialized on A: $${notesOnA}`)
    // OX-2061: an account with nothing to move, registered on A before the cutover.
    const emptyHandle = `em${Date.now().toString(36)}`
    const emptyContext = await browser.newContext({ ...devices["Desktop Chrome"], baseURL })
    contexts.push(emptyContext)
    const emptyPage = await emptyContext.newPage()
    forwardBrowserProblems(emptyPage, "empty")
    const emptyAuthenticator = await addVirtualAuthenticator(emptyContext, emptyPage)
    // The least the chain takes. What it leaves goes to another account below, before the cutover.
    await onboard(emptyPage, emptyHandle, 2_400_000, {
      fund: async (address) =>
        fundSipaAddress(
          address,
          await signedRegistrationFloor(await storedRegistrationTerms(emptyPage)),
        ),
    })
    await pollBalance(emptyPage, 240_000).toBeGreaterThan(0.01)
    stamp(`onboarded the empty account @${emptyHandle}, $${await walletBalance(emptyPage)} left`)
    // A registration swept by hand: once its address shows, the account's sends to A fail, so it
    // requests no sweep and claims nothing. What the fee leaves is a deposit on A never claimed.
    const stuckHandle = `st${Date.now().toString(36)}`
    const stuckContext = await browser.newContext({ ...devices["Desktop Chrome"], baseURL })
    contexts.push(stuckContext)
    const stuckPage = await stuckContext.newPage()
    forwardBrowserProblems(stuckPage, "stuck")
    const stuckAuthenticator = await addVirtualAuthenticator(stuckContext, stuckPage)
    await injectWallet(stuckPage)
    await onboard(stuckPage, stuckHandle, 2_400_000, {
      fund: async (address) => {
        await failSourceSends(stuckContext)
        await fundSipaAddress(
          address,
          (await signedRegistrationFloor(await storedRegistrationTerms(stuckPage))) +
            STUCK_REMAINDER,
        )
        await sweepByHand(stuckPage, l1, address as Address)
      },
    })
    const stuckSipa = (await pendingRegistrationRecord(stuckPage))!
    const stuckDeposit = await sweptDeposit(l1, stuckSipa.sipaAddress as Address)
    stamp(
      `@${stuckHandle} swept its registration ${stuckSipa.sipaAddress} by hand: ` +
        `${formatUnits(stuckDeposit.args.amount, 18)} at inbox index ${stuckDeposit.args.index}`,
    )
    // A plain deposit address taken once the account's sends to A fail, then funded and swept by
    // hand. No `SIPA` event announces it, so only this browser's v5 database knows it.
    const strandedHandle = `sd${Date.now().toString(36)}`
    const strandedContext = await browser.newContext({ ...devices["Desktop Chrome"], baseURL })
    contexts.push(strandedContext)
    const strandedPage = await strandedContext.newPage()
    forwardBrowserProblems(strandedPage, "stranded")
    await addVirtualAuthenticator(strandedContext, strandedPage)
    await injectWallet(strandedPage)
    await onboard(strandedPage, strandedHandle, 2_400_000)
    await pollBalance(strandedPage, 240_000).toBeGreaterThan(0.01)
    await failSourceSends(strandedContext)
    const strandedSipa = await unannouncedDepositAddress(strandedPage)
    await fundSipaAddress(strandedSipa, STRANDED_AMOUNT)
    await sweepByHand(strandedPage, l1, strandedSipa)
    const strandedDeposit = await sweptDeposit(l1, strandedSipa)
    stamp(
      `@${strandedHandle} swept its unannounced deposit ${strandedSipa}: ` +
        `${formatUnits(strandedDeposit.args.amount, 18)} at inbox index ${
          strandedDeposit.args.index
        }`,
    )
    // Then nothing on A can move for the empty account.
    await sendToTag(emptyPage, strandedHandle)
    await navigateTo(emptyPage, "Home")
    await pollBalance(emptyPage, 600_000).toBe(0)
    stamp(`@${emptyHandle} sent all it had to @${strandedHandle}`)
    // An ordinary SIPA deposit nothing spends before the freeze: it refunds as a frozen deposit.
    const depositsFrom = await l1.getBlockNumber()
    await run("fund-sipa", `pnpm oxide:sandbox:fund-sipa --tag ${handle} --amount 10`, {
      AZTEC_NODE_URL: SOURCE_NODE,
    })
    const fundedSipa = sipaFunded("fund-sipa")
    const firstSweep = await waitForSweep(l1, fundedSipa, depositsFrom, stamp)
    stamp(`unspent deposit swept on A from ${fundedSipa}`)
    // The day's allowance paid for the link's voucher and one sweep, and has too little for four more.
    await warpChainByDay()
    // Two more, so the run proves and sends several later batches.
    const moreSipas: Address[] = []
    for (const n of [2, 3]) {
      await run(`fund-sipa-${n}`, `pnpm oxide:sandbox:fund-sipa --tag ${handle} --amount 10`, {
        AZTEC_NODE_URL: SOURCE_NODE,
      })
      const sipa = sipaFunded(`fund-sipa-${n}`)
      await waitForSweep(l1, sipa, depositsFrom, stamp)
      moreSipas.push(sipa)
    }
    stamp(`two more deposits swept on A from ${moreSipas.join(", ")}`)
    // OX-2003: a deposit that leaves less than a refund moves stays on A.
    const depositFee = 10n * 10n ** 18n - firstSweep.args.amount!
    const tinyDeposit = formatUnits(depositFee + TINY_AMOUNT, 18)
    await run(
      "fund-sipa-tiny",
      `pnpm oxide:sandbox:fund-sipa --tag ${handle} --amount ${tinyDeposit}`,
      { AZTEC_NODE_URL: SOURCE_NODE },
    )
    const tinySipa = sipaFunded("fund-sipa-tiny")
    await waitForSweep(l1, tinySipa, depositsFrom, stamp)
    stamp(`tiny deposit swept on A from ${tinySipa}`)
    // Runbook §6c step 2: a second deposit swept after A's last block, frozen unprocessed below. It
    // goes in before the cutover, which moves the tag and the resolver's SIPA watcher to B.
    const fundedAt = await l1.getBlockNumber()
    await run(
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
    await run("roll-portal", "pnpm oxide:sandbox:roll-portal", {
      OXIDE_SANDBOX_METADATA_MIGRATION: "1",
      AZTEC_NODE_URL: DESTINATION_NODE,
      AZTEC_NODE_ADMIN_URL: DESTINATION_ADMIN,
    })
    const manifest = await (await page.request.get(MANIFEST_URL)).json()
    const entryB = oxideManifestEntries(manifest).at(-1)!
    const portalB = entryB.portal as string
    expect(entryB.accountMetadataRegistry).toBeTruthy()
    const profile = await (
      await page.request.get("http://localhost:8083/profiles/sandbox.json")
    ).json()
    expect(Object.keys(profile.versions)).toEqual([profile.current])
    const currentVersion = profile.versions[profile.current]
    expect(currentVersion.nodeUrl).toBe(DESTINATION_NODE)
    const sourceProfileUrl = profile.shared.previousGenerationProfile
    expect(sourceProfileUrl).toMatch(/\/profiles\/sandbox-history-/)
    const sourceResponse = await page.request.get(sourceProfileUrl)
    expect(sourceResponse.ok()).toBe(true)
    const sourceProfile = await sourceResponse.json()
    expect(sourceProfile.versions[sourceProfile.current].nodeUrl).toBe(SOURCE_NODE)
    stamp(`rolled to ${portalB} on rollup 2`)
    // A has a bridge for each of its tokens, and the roll deployed B with one.
    const entryA = oxideManifestEntries(JSON.parse(readFileSync(HISTORIC_MANIFEST, "utf8"))).find(
      ({ token }) => token === entryB.token,
    )!
    const portalA = entryA.portal as Address
    // Runbook §6c step 5: A's funds move only through B's migration feature for A.
    await run(
      "migration-feature",
      `pnpm oxide:sandbox:migration-feature --source-portal ${portalA}`,
      {},
    )
    stamp(`deployed B's migration feature for ${portalA}`)
    await run(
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

    // The hand-swept registration's deposit, first after the cutover: 1 Choose counts it on A, and
    // the upgrade refunds it to B.
    stops.push(watchAnalyticsPrompt(stuckPage, analyticsPrompts))
    await stuckPage.goto("/")
    await expect(stuckPage.getByTestId("cutover-choose")).toBeVisible({ timeout: 600_000 })
    const stuckAmount = stuckDeposit.args.amount
    await expect
      .poll(
        async () =>
          Math.abs((await chosenBalance(stuckPage)) - Number(formatUnits(stuckAmount, 18))),
        { timeout: 300_000 },
      )
      .toBeLessThan(0.02)
    await stuckPage.getByTestId("cutover-upgrade").click({ timeout: 600_000 })
    const moveFunds = stuckPage.getByTestId("cutover-move-funds")
    // The record update and the deposit.
    await expect(moveFunds).toContainText("Confirm with passkey twice", { timeout: 300_000 })
    await stuckPage.screenshot({ path: logPath("stuck-registration.png") })
    stamp(`@${stuckHandle}'s 1 Choose counts the deposit on A`)
    const stuckFrom = await l1.getBlockNumber()
    const stuckPromptsBefore = await assertionCount(stuckAuthenticator)
    await confirmUpgrade(stuckPage, [portalB, portalA])
    expect((await assertionCount(stuckAuthenticator)) - stuckPromptsBefore).toBe(2)
    // A frozen-deposit refund names the deposit by a private nullifier, not its inbox index: the
    // one the run selected for this account's only deposit.
    const stuckSelection = Object.values(await walletEntries(stuckPage)).flatMap((raw) => {
      try {
        const batch = JSON.parse(raw)
        return batch?.sourceKind === "frozen-deposit" ? (batch.sourceSelection as string[]) : []
      } catch {
        return []
      }
    })
    const stuckRefunds = await l1.getLogs({
      address: portalA,
      event: REFUND_EVENT,
      fromBlock: stuckFrom,
    })
    expect(
      stuckRefunds.map((log) => [log.args.flow, log.args.nullifier, log.args.executionAmount]),
    ).toEqual([[FROZEN_DEPOSIT_REFUND, stuckSelection[0], stuckAmount]])
    expect(stuckSelection).toHaveLength(1)
    const stuckRefundTx = stuckRefunds[0]!.transactionHash
    const stuckMigrated = await l1.getLogs({
      address: stuckRefunds[0]!.args.executor,
      event: MIGRATED_EVENT,
      fromBlock: stuckFrom,
    })
    expect(
      stuckMigrated.map((log) => [log.transactionHash, log.args.migrated, log.args.relayerTip]),
    ).toEqual([[stuckRefundTx, stuckAmount, 0n]])
    await expect
      .poll(() => recordedBalance(stuckPage, entryB.l2Token as string), { timeout: 300_000 })
      .toBe(stuckAmount)
    stamp(`@${stuckHandle}'s deposit refunded whole to B`)

    // The unannounced deposit: the upgrade moves the account's other funds and leaves it on A. Settings
    // refunds it to a pasted address, and the account's L1 wallet pays the gas.
    stops.push(watchAnalyticsPrompt(strandedPage, analyticsPrompts))
    await strandedPage.goto("/")
    const strandedFrom = await l1.getBlockNumber()
    await strandedPage.getByTestId("cutover-upgrade").click({ timeout: 900_000 })
    await expect(strandedPage.getByTestId("cutover-move-funds")).toBeVisible({ timeout: 300_000 })
    await confirmUpgrade(strandedPage, [portalB, portalA])
    const strandedAmount = strandedDeposit.args.amount
    const depositRefunds = async (from: bigint) =>
      (
        await l1.getLogs({
          address: portalA,
          event: REFUND_EVENT,
          args: { flow: FROZEN_DEPOSIT_REFUND },
          fromBlock: from,
        })
      ).map((log) => log.args.executionAmount)
    expect(
      await depositRefunds(strandedFrom),
      "the upgrade found the unannounced deposit",
    ).not.toContain(strandedAmount)
    await strandedPage.goto("/")
    stamp(`@${strandedHandle} upgraded, its unannounced deposit left on A`)
    const tokenA = bridgeUnderlying(entryA as { token: string; underlying?: string }) as Address
    const pastedBalance = () =>
      l1.readContract({
        address: tokenA,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [PASTED_RECIPIENT],
      })
    const pastedBefore = await pastedBalance()
    const refundFrom = await l1.getBlockNumber()
    await recoverFromSettings(strandedPage, strandedSipa, tokenA, { previousVersion: true })
    const refundSheet = strandedPage.getByRole("dialog", { name: "Refund a v5 deposit" })
    await expect(refundSheet).toContainText(formatUnits(strandedAmount, 18), { timeout: 600_000 })
    await refundSheet.getByLabel("Send to").fill(PASTED_RECIPIENT)
    await connectInjectedWallet(strandedPage, refundSheet)
    await refundSheet.getByRole("button", { name: "Refund", exact: true }).click()
    await expect(refundSheet.getByText("Deposit refunded")).toBeVisible({ timeout: 1_200_000 })
    expect(await depositRefunds(refundFrom)).toEqual([strandedAmount])
    expect((await pastedBalance()) - pastedBefore).toBe(strandedAmount)
    stamp(`@${strandedHandle}'s deposit refunded from Settings to ${PASTED_RECIPIENT}`)
    // The refunds the side accounts sent, which the main account's checks leave out.
    const sideRefundTxs = new Set(
      (await l1.getLogs({ address: portalA, event: REFUND_EVENT, fromBlock: stuckFrom })).map(
        (log) => log.transactionHash,
      ),
    )

    // The user comes back to the wallet, which now boots rollup 2 with no session there. OX-2165: it
    // signs in from the session rollup 1's database kept, with no prompt, and the analytics answer
    // carries over.
    stops.push(watchAnalyticsPrompt(page, analyticsPrompts))
    const refuseSecond = process.env.QA_REFUSE_SECOND === "1"
    const reloadPreparing = process.env.QA_RELOAD_PREPARING === "1"
    const stopPreparing = process.env.QA_STOP_PREPARING === "1"
    await page.addInitScript(approvalGate, refuseSecond ? 2 : 0)
    const before = await assertionCount(authenticator)
    await page.goto("/")
    await expect(page.getByTestId("cutover-choose")).toBeVisible({ timeout: 600_000 })
    expect(await assertionCount(authenticator)).toBe(before)
    stamp("stayed signed in across the cutover with no passkey prompt")
    // OX-2000: 1 Choose counts the notes, every deposit and the open link (OX-1985) on A.
    const [sweep] = await sweeps(l1, fundedSipa)
    const moreSweeps = await Promise.all(
      moreSipas.map(async (sipa) => (await sweeps(l1, sipa))[0]!),
    )
    const dai = (amount: bigint) => Number(formatUnits(amount, 18))
    const frozenAmounts = [sweep!, ...moreSweeps].map((s) => s.args.amount!)
    const onA =
      notesOnA +
      dai(
        [...frozenAmounts, unprocessedSweep.args.amount!, LINK_AMOUNT].reduce((a, b) => a + b, 0n),
      )
    await expect
      .poll(async () => Math.abs((await chosenBalance(page)) - onA), { timeout: 300_000 })
      .toBeLessThan(0.02)
    await page.screenshot({ path: logPath("choose.png") })
    stamp(`1 Choose counts $${onA} on A`)
    await page.getByTestId("cutover-upgrade").click({ timeout: 600_000 })
    // OX-2138: the sheet names the approvals: the record update, the notes and each of the four
    // deposits. The link's refund asks none, and the tiny deposit gets no refund.
    const approvalsNamed = 6
    await expect(page.getByTestId("cutover-move-funds")).toContainText(
      "Confirm with passkey six times",
      { timeout: 300_000 },
    )

    // The leave guard: leaving asks first only while the run binds the tab.
    const leavePrompts: string[] = []
    page.on("dialog", (dialog) => {
      if (dialog.type() !== "beforeunload") return
      leavePrompts.push(lastPhase)
      void dialog.accept()
    })
    // A reload's unlock asks the passkey too; it is not one of the upgrade's approvals.
    let unlockPrompts = 0
    // Returns how many leave prompts the reload raised.
    const reload = async (until: Locator) => {
      Object.assign(carried, await approvals())
      const guarded = leavePrompts.length
      const before = await assertionCount(authenticator)
      await page.reload()
      await unlockIfLocked(page, until, 240_000)
      await expect(until).toBeVisible({ timeout: 240_000 })
      unlockPrompts += (await assertionCount(authenticator)) - before
      return leavePrompts.length - guarded
    }
    const migrateStart = Date.now()
    const promptsBefore = await assertionCount(authenticator)
    // OX-2136: the browser answers a passkey request only while the run is preparing.
    const confirm = async () => {
      await page.evaluate(() => ((window as unknown as QaWindow).__approvalGate.armed = true))
      await page.getByTestId("cutover-confirm-upgrade").click({ timeout: 240_000 })
    }
    // A stopped run starts again, and asks only for the approvals still to give.
    const startAgain = async () => {
      await page.getByTestId("cutover-start-again").click({ timeout: 240_000 })
      await confirm()
    }
    await confirm()
    stamp("confirmed the upgrade")
    let lastPhase = ""
    // The durable records settle, whatever the modal shows: the record update's run on B, then A's
    // funds. A phase names A's run while it is going; the upgrade is done once both are.
    const runs = async () => {
      const all = await runRecords(page)
      return { registration: all[portalB.toLowerCase()], funds: all[portalA.toLowerCase()] }
    }
    const phase = async () => {
      const { registration, funds } = await runs()
      const active = [funds, registration].find((run) => run && run.phase !== "done")
      if (active) return active.phase ?? "running"
      return registration && funds ? "done" : "running"
    }
    // A reload starts a new gate: what the one before it counted is carried.
    const carried = { granted: 0, refused: 0 }
    const approvals = async () => {
      const gate = await page.evaluate(() => {
        const { granted, refused } = (window as unknown as QaWindow).__approvalGate
        return { granted, refused }
      })
      return { granted: carried.granted + gate.granted, refused: carried.refused + gate.refused }
    }
    // What each checkpoint saw, asserted once the run is done.
    const checks: {
      refused?: true
      preparingReload?: { leave: number }
      stopped?: { fundsSent?: boolean; bootstrapTx?: string }
      arrivingReload?: { leave: number }
    } = {}
    await expect
      .poll(
        async () => {
          const now = await phase()
          if (now !== lastPhase) {
            lastPhase = now
            stamp(`phase: ${now}`)
          }
          // A's run prepares last: once it is past preparing, nothing may ask again.
          const { funds } = await runs()
          if (funds && funds.phase !== "preparing" && funds.phase !== "needsAttention")
            await page.evaluate(
              () => ((window as unknown as QaWindow).__approvalGate.closed = true),
            )
          const { granted, refused } = await approvals()
          // The record update is approved, and the refusal of A's notes stops the run.
          if (refuseSecond && !checks.refused && refused === 1) {
            await startAgain()
            checks.refused = true
            stamp("started again after a refused approval")
            return now
          }
          // A reload while approving asks before leaving. The run waits for the next approval's tap: the
          // record update and A's notes are approved.
          if (
            reloadPreparing &&
            !checks.preparingReload &&
            funds?.phase === "preparing" &&
            (funds.approvals?.approved ?? 0) >= 1
          ) {
            const leave = await reload(page.getByTestId("cutover-stopped"))
            await startAgain()
            checks.preparingReload = { leave }
            stamp("started again after a reload while approving")
            return now
          }
          // Stopped during the last proof: nothing is sent, and the next start asks nothing.
          if (stopPreparing && !checks.stopped && granted >= approvalsNamed) {
            await page.getByTestId("cutover-cancel").click()
            await page
              .getByTestId("cutover-leave")
              .getByRole("button", { name: "Stop upgrade" })
              .click()
            await expect(page.getByTestId("cutover-stopped")).toBeVisible({ timeout: 60_000 })
            await page.waitForTimeout(15_000)
            const { funds, registration } = await runs()
            checks.stopped = {
              fundsSent: funds?.fundsSent,
              bootstrapTx: registration?.bootstrapTx,
            }
            await startAgain()
            stamp(`started again after a stop during the last proof: ${funds?.phase}`)
            return now
          }
          // Every batch is sent, and the run is arriving, or waiting once a follower has it: the
          // upgrade frees the tab, and a reload finishes it on its own.
          if ((now === "arriving" || now === "waiting") && !checks.arrivingReload) {
            await expect(
              page
                .getByTestId("cutover-notify")
                .or(page.getByTestId("cutover-upgrade-done"))
                .first(),
            ).toBeVisible({ timeout: 60_000 })
            const leave = await reload(
              page.getByTestId("cutover-upgrading").or(page.getByTestId("wallet-balance")).first(),
            )
            checks.arrivingReload = { leave }
            stamp(`reloaded while ${now}`)
            return now
          }
          const error = page.getByTestId("cutover-error")
          if (await error.isVisible()) return `error: ${await error.textContent()}`
          // Each approval after the first waits for a tap.
          const usePasskey = page.getByTestId("cutover-use-passkey")
          if (await usePasskey.isVisible()) await usePasskey.click()
          return phase()
        },
        // The last refunds can arrive within seconds of their send.
        { timeout: 3_000_000, intervals: [1_000] },
      )
      .toMatch(/^(done|error)/)
    expect(await phase()).toBe("done")
    const prompts = (await assertionCount(authenticator)) - promptsBefore
    stamp(
      `migration settled in ${Math.round(
        (Date.now() - migrateStart) / 1000,
      )}s with ${prompts} passkey prompt(s)`,
    )
    // Each approval the sheet named, asked for once, all while preparing.
    expect(prompts - unlockPrompts).toBe(approvalsNamed)
    // The tab is bound until every batch is sent, and free after.
    expect(checks.arrivingReload).toEqual({ leave: 0 })
    if (reloadPreparing) expect(checks.preparingReload).toEqual({ leave: 1 })
    if (stopPreparing)
      expect(checks.stopped).toEqual({ fundsSent: undefined, bootstrapTx: undefined })
    expect(await approvals()).toEqual({ granted: approvalsNamed, refused: refuseSecond ? 1 : 0 })

    // Home comes back once the wallet has read what landed. A page that saw the run end says so first.
    await expect(page.getByTestId("cutover-upgrading")).toHaveCount(0, { timeout: 600_000 })
    await page.addLocatorHandler(page.getByTestId("cutover-go-to-wallet"), (go) => go.click())
    await navigateTo(page, "Home")
    // The notes, about $80, the four $10 deposits and the $20 link, less the tips and fees.
    await pollBalance(page, 1_200_000).toBeGreaterThan(119)
    stamp("balance on B")
    // With the upgrade done, and the wallet past its last check, Send opens.
    await expect(page.getByTestId("upgrade-banner")).toHaveCount(0, { timeout: 600_000 })
    await navigateTo(page, "Send")
    await expect(page).toHaveURL(/\/send$/, { timeout: 300_000 })
    await expect(page.getByTestId("migration-detected-modal")).toHaveCount(0)
    await navigateTo(page, "Home")
    stamp("Send opens once the upgrade is done")
    const refundLogs = async (flow: number) =>
      (
        await l1.getLogs({ address: portalA, event: REFUND_EVENT, args: { flow }, fromBlock: 0n })
      ).filter((log) => !sideRefundTxs.has(log.transactionHash))
    const noteLogs = await refundLogs(FROZEN_NOTES_REFUND)
    const frozenLogs = await refundLogs(FROZEN_DEPOSIT_REFUND)
    const unprocessedLogs = await refundLogs(UNPROCESSED_DEPOSIT_REFUND)
    const amounts = (logs: typeof noteLogs) => logs.map((log) => log.args.executionAmount)
    const noteRefunds = amounts(noteLogs)
    const frozenRefunds = amounts(frozenLogs)
    const unprocessedRefunds = amounts(unprocessedLogs)
    stamp(`frozen-notes refunds on A: ${noteRefunds.join(", ")}`)
    stamp(`frozen-deposit refunds on A: ${frozenRefunds.join(", ")}`)
    stamp(`unprocessed-deposit refunds on A: ${unprocessedRefunds.join(", ")}`)
    // The portal refunds each deposit's credited amount, which its sweep logged.
    for (const amount of frozenAmounts) expect(frozenRefunds).toContain(amount)
    expect(unprocessedRefunds).toEqual([unprocessedSweep.args.amount])
    // OX-1985: the open link's escrow refunds its note in a batch of its own.
    expect(noteRefunds).toContain(LINK_AMOUNT)
    // Every refund on A arrives whole on B: the batches pay no tip and the upgrade no fee.
    const refunded = [...noteRefunds, ...frozenRefunds, ...unprocessedRefunds].reduce<bigint>(
      (total, amount) => total + amount!,
      0n,
    )
    await expect
      .poll(() => recordedBalance(page, entryB.l2Token as string), { timeout: 300_000 })
      .toBe(refunded)
    stamp(`B holds exactly what A refunded: ${formatUnits(refunded, 18)}`)
    // Each refund on A moves to B as one `Migrated` of the same amount, in the same transaction, with no tip.
    const refundsOnA = [...noteLogs, ...frozenLogs, ...unprocessedLogs].sort(byPosition)
    const executors = [...new Set(refundsOnA.map((log) => log.args.executor!))]
    const migratedOnB = (
      await Promise.all(
        executors.map((address) => l1.getLogs({ address, event: MIGRATED_EVENT, fromBlock: 0n })),
      )
    )
      .flat()
      .filter((log) => !sideRefundTxs.has(log.transactionHash))
      .sort(byPosition)
    expect(
      migratedOnB.map((log) => [log.transactionHash, log.args.migrated, log.args.relayerTip]),
    ).toEqual(refundsOnA.map((log) => [log.transactionHash, log.args.executionAmount, 0n]))
    stamp(`each of A's ${refundsOnA.length} refunds is one tip-free Migrated on B`)

    // OX-2142: one Upgrade row counts every batch, and its sheet is complete once each has arrived.
    await navigateTo(page, "Activity")
    const upgradeRow = page.getByRole("button", { name: "Open upgrade details" })
    await expect(upgradeRow).toHaveCount(1)
    await expect(upgradeRow).toContainText(Number(formatUnits(refunded, 18)).toFixed(2))
    await upgradeRow.click()
    const upgradeSheet = page.getByRole("dialog", { name: "Upgrade details" })
    await expect(upgradeSheet.getByText("Complete", { exact: true })).toBeVisible({
      timeout: 600_000,
    })
    await expect(page.getByTestId("upgrade-legs").getByRole("button")).toHaveCount(6)
    await page.screenshot({ path: logPath("upgrade-legs.png") })
    await page.keyboard.press("Escape")
    stamp("one Upgrade row with its six batches")

    await page.reload()
    const bell = page.getByRole("button", { name: "Notifications" })
    await unlockIfLocked(page, bell, 240_000)
    await page.waitForTimeout(60_000)
    await expect(page.getByTestId("cutover-choose")).toHaveCount(0)
    stamp("no prompt after reload")
    // OX-2003: only the tiny deposit is left, as a notification that opens the dialog's list.
    const tinyLine = "<$0.01 too small to move"
    await expect
      .poll(() => residualsRow(page), { timeout: 300_000 })
      .toMatchObject({
        description: tinyLine,
      })
    await bell.click()
    await page.locator(".zkm-notification-row__open", { hasText: tinyLine }).click()
    const list = page.getByTestId("migration-residuals-modal")
    await expect(list).toContainText("can't be moved now")
    // Past the sheet's entry animation.
    await page.waitForTimeout(1_000)
    await page.screenshot({ path: logPath("residuals-list.png") })
    // The text button, not the corner ✕ of the same name.
    await list.getByRole("button", { name: "Close" }).last().click()
    await page.reload()
    await unlockIfLocked(page, bell, 240_000)
    await expect
      .poll(
        async () => {
          const row = await residualsRow(page)
          return row?.description
        },
        { timeout: 300_000 },
      )
      .toBe(tinyLine)
    stamp("the tiny deposit's row opens the list and survives a reload")
    // Too little for a relay on A, so Withdraw is this version's own.
    await navigateTo(page, "Withdraw")
    await expect(await startExistingWithdrawal(page)).toBeVisible()
    await expect(page.getByTestId("cutover-withdraw-choice")).toHaveCount(0)
    await page.keyboard.press("Escape")
    stamp("Withdraw opens on this version")

    // OX-2061: the empty account lands on rollup 2 still signed in. Its upgrade is the record update
    // alone, so Home stays up and offers it on its banner (OX-2160).
    stops.push(watchAnalyticsPrompt(emptyPage, analyticsPrompts))
    await emptyPage.goto("/")
    const emptyBanner = emptyPage.getByTestId("upgrade-banner")
    await expect(emptyBanner).toBeVisible({ timeout: 600_000 })
    await expect(emptyPage.getByTestId("cutover-choose")).toHaveCount(0)
    // Every action asks for the upgrade first (Figma 12709:37036).
    await navigateTo(emptyPage, "Send")
    const asked = emptyPage.getByTestId("migration-detected-modal")
    await expect(asked).toContainText("Upgrade to send", { timeout: 300_000 })
    await expect(emptyPage).not.toHaveURL(/\/send$/)
    await asked.getByRole("button", { name: "Maybe later" }).click()
    stamp("the empty account's Send asks it to upgrade its tag")
    // The banner opens the sign sheet at once.
    await navigateTo(emptyPage, "Home")
    await emptyBanner.click()
    const emptySheet = emptyPage.getByTestId("cutover-move-funds")
    await expect(emptySheet).toContainText("Update your account", { timeout: 300_000 })
    await expect(emptySheet).toContainText("Confirm with passkey once", { timeout: 300_000 })
    await emptyPage.screenshot({ path: logPath("empty-registration.png") })
    const emptyPromptsBefore = await assertionCount(emptyAuthenticator)
    await confirmUpgrade(emptyPage, [portalB])
    expect((await assertionCount(emptyAuthenticator)) - emptyPromptsBefore).toBe(1)
    expect(Object.keys(await runRecords(emptyPage))).toEqual([portalB.toLowerCase()])
    await expect
      .poll(() => recordedBalance(emptyPage, entryB.l2Token as string), { timeout: 300_000 })
      .toBe(0n)
    stamp("the empty account's tag upgraded with one approval and no deposit")
    expect(analyticsPrompts, "rollup 2 asked about analytics again").toHaveLength(0)

    if (process.env.QA_PAUSE) await page.pause()
  } finally {
    for (const stop of stops) stop()
    for (const extra of contexts) await extra.close().catch(() => {})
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

/** Creates a payment link for `amount` dollars from Home and waits for it to land on chain. */
async function createPaylink(page: Page, amount: string): Promise<void> {
  await openCreatePaymentLink(page)
  await page.getByLabel("Amount", { exact: true }).fill(amount)
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Review" }).click()
  await expect(page.getByTestId("paylink-create")).toBeEnabled({ timeout: 180_000 })
  await page.getByTestId("paylink-create").click()
  await openCreatedPaylink(page, 600_000)
  const mine = pacedMiner()
  await expect
    .poll(
      async () => {
        await mine()
        const rows = await readAccountRecords<{ flow: string; state: string }>(page, "operations")
        return rows.find((row) => row.flow === "paylink-create")?.state
      },
      { timeout: 600_000, intervals: CHAIN_READ_POLL.intervals },
    )
    .toBe("settled")
  await page.getByRole("button", { name: "Close" }).click()
  await navigateTo(page, "Home")
}

/**
 * Rollup 2 carries the analytics answer from rollup 1's database. If the prompt shows there anyway,
 * possibly under the migration dialog, records `page` in `seen` and declines it so the run goes on,
 * until the returned stop is called.
 */
function watchAnalyticsPrompt(page: Page, seen: Page[]): () => void {
  const heading = page.getByRole("heading", { name: "Help improve zk.money" })
  const decline = page.getByRole("button", { name: "No thanks" })
  const timer = setInterval(() => {
    void (async () => {
      if (!(await heading.isVisible().catch(() => false))) return
      if (!seen.includes(page)) seen.push(page)
      await decline.dispatchEvent("click", undefined, { timeout: 1_000 }).catch(() => {})
    })()
  }, 1_000)
  return () => clearInterval(timer)
}

/** The "Money on an old version" entry, as the bell lists it; a dismissed entry is not listed. */
async function residualsRow(
  page: Page,
): Promise<{ title: string; description: string } | undefined> {
  return (await bellEntries(page)).find((entry) => entry.title === "Money on an old version")
}

interface RunRecord {
  phase?: string
  bootstrapTx?: string
  fundsSent?: boolean
  approvals?: { approved: number; total: number }
}

/** Each saved upgrade run by its source portal; a run's batches and approvals are stored under it. */
async function runRecords(page: Page): Promise<Record<string, RunRecord>> {
  const records: Record<string, RunRecord> = {}
  for (const [key, value] of Object.entries(await walletEntries(page))) {
    const source = key.match(/\.metadata-migration\/0x[0-9a-f]{40}\/(0x[0-9a-f]{40})\/[^/]+$/i)?.[1]
    if (source) records[source.toLowerCase()] = JSON.parse(value) as RunRecord
  }
  return records
}

/** The account's balance of `token` on this version, in base units, as the wallet records it. */
async function recordedBalance(page: Page, token: string): Promise<bigint | undefined> {
  const id = await readWalletKey(page, "webwallet.storageId")
  if (!id) return undefined
  const records = storedRecords<{ scope: string; token: string; atomic: { $bigint: string } }>(
    await walletEntries(page, `obsidion.${id}.`),
    "balances",
  )
  const record = records.find(
    (r) => !r.scope.includes("/old/") && r.token.toLowerCase() === token.toLowerCase(),
  )
  return record && BigInt(record.atomic.$bigint)
}

interface QaWindow {
  __approvalGate: {
    armed: boolean
    closed: boolean
    refuseNth: number
    granted: number
    refused: number
  }
}

/**
 * Runs before the app: answers `navigator.credentials.get` only until the spec closes the gate, and
 * refuses the `refuseNth` request once armed, once per tab. A refusal is the `NotAllowedError` Chrome
 * gives a request with no user activation.
 */
function approvalGate(refuseNth: number) {
  const gate = { armed: false, closed: false, refuseNth, granted: 0, refused: 0, asked: 0 }
  ;(window as unknown as QaWindow).__approvalGate = gate
  if (sessionStorage.getItem("qa-approval-refused") === "1") gate.refuseNth = 0
  const get = navigator.credentials.get.bind(navigator.credentials)
  const stub = async (options?: CredentialRequestOptions) => {
    if (gate.armed && (gate.closed || ++gate.asked === gate.refuseNth)) {
      if (!gate.closed) sessionStorage.setItem("qa-approval-refused", "1")
      gate.refused++
      throw new DOMException(
        "The operation either timed out or was not allowed.",
        "NotAllowedError",
      )
    }
    const credential = await get(options)
    if (gate.armed) gate.granted++
    return credential
  }
  // Non-configurable, so the page's lock leaves the stand-in where it is.
  Object.defineProperty(navigator.credentials, "get", { value: stub })
}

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

/** Fails the context's sends to A, so it requests no sweep there and claims nothing. */
async function failSourceSends(context: BrowserContext) {
  await context.route(
    (url) => url.origin === SOURCE_NODE,
    (route) =>
      /"method":"\w*sendTx"/.test(route.request().postData() ?? "")
        ? route.abort()
        : route.continue(),
  )
}

/** The portal `Deposit` of `sipa`'s only sweep. */
async function sweptDeposit(l1: PublicClient, sipa: Address) {
  const [sweep] = await sweeps(l1, sipa)
  const [deposit] = parseEventLogs({
    abi: [DEPOSIT_EVENT],
    logs: (await l1.getTransactionReceipt({ hash: sweep!.transactionHash })).logs,
  })
  return deposit!
}

/**
 * A deposit address whose broadcast never lands, with the context's sends to A failing: an address
 * is broadcast only once it is funded.
 */
async function unannouncedDepositAddress(page: Page): Promise<Address> {
  await navigateTo(page, "Deposit")
  return (await waitForDepositAddress(page)) as Address
}

/** What 1 Choose counts as the account's balance, in dollars. */
async function chosenBalance(page: Page): Promise<number> {
  const total = page.getByTestId("cutover-choose").locator(".ww-cutover__balance-total")
  return Number((await total.innerText()).replace(/[^0-9.]/g, ""))
}

/** Confirms the upgrade on its sheet and taps each passkey prompt until the runs are done. */
async function confirmUpgrade(page: Page, portals: string[]) {
  await page.getByTestId("cutover-move-funds").getByTestId("cutover-confirm-upgrade").click()
  await expect
    .poll(
      async () => {
        // The run waits for a tap before each approval.
        const usePasskey = page.getByTestId("cutover-use-passkey")
        if (await usePasskey.isVisible()) await usePasskey.click()
        const all = await runRecords(page)
        return portals.map((portal) => all[portal.toLowerCase()]?.phase)
      },
      { timeout: 3_000_000, intervals: [5_000] },
    )
    .toEqual(portals.map(() => "done"))
}

/**
 * Sweeps the newest deposit from its Activity row with the injected L1 wallet, as a user does when
 * no relayer picks it up, and waits for the `Sweep` of `sipa`.
 */
async function sweepByHand(page: Page, l1: PublicClient, sipa: Address) {
  // Home or Deposit holds the deposit sheet open while the funds wait.
  await page.keyboard.press("Escape")
  await navigateTo(page, "Activity")
  // Activity lists the newest row first, once the sync sees the funds.
  const sweepManually = page.getByRole("button", { name: "Add to balance" })
  await expect(async () => {
    if (await page.getByRole("dialog").count()) await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "Open deposit details" }).first().click()
    await expect(sweepManually).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout: 300_000, intervals: [5_000] })
  await sweepManually.click()
  const sheet = page.getByRole("dialog").filter({ hasText: "Finish deposit" }).last()
  await connectInjectedWallet(page, sheet)
  await sheet.getByRole("button", { name: "Finish deposit" }).click({ timeout: 120_000 })
  await expect
    .poll(async () => (await sweeps(l1, sipa)).length, { timeout: 300_000, intervals: [2_000] })
    .toBe(1)
  // A swept registration confirms the tag, and a load before the passkey's record names it would lose the name.
  await expect.poll(() => passkeyNameHint(page), { timeout: 120_000 }).not.toBeNull()
  // A load closes the detail and its sheet. Escape would also decline the analytics question, which a confirmed account
  // is asked and `onboard` answers.
  await page.goto("/")
}

/** Runs `command` beside this process, which must keep answering the requests it routes for the pages. */
async function run(name: string, command: string, env: Record<string, string>): Promise<void> {
  const log = logPath(`${name}.log`)
  const fd = openSync(log, "w")
  const child = spawn(command, {
    shell: true,
    cwd: SANDBOX_ENV_DIR,
    stdio: ["ignore", fd, fd],
    env: { ...process.env, LOG_LEVEL: "info", ...env },
    timeout: 1_800_000,
  })
  const [code, signal] = await once(child, "close")
  if (code !== 0) throw new Error(`${name} failed with ${signal ?? code}\n${tail(log, 80)}`)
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
