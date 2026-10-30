// Manual QA, not scheduled in CI: runbook §6c end to end, the operator's cutover to a second
// rollup and then the browser flow a user goes through. Needs real refund circuits (§2b step 3)
// and a fresh `pnpm sandbox:down --wipe && pnpm sandbox:up --no-ticker`. Run it with
// `pnpm test:e2e:qa:two-rollup`; `QA_PAUSE=1` runs headed and pauses before teardown, both
// accounts' browsers still open, for a manual pass.
import { bridgeUnderlying, oxideManifestEntries } from "@obsidion/core/oxide"
import { execSync, spawn, type ChildProcess } from "node:child_process"
import { mkdirSync, openSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  devices,
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test"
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
  raceErrorModal,
  bellEntries,
  readAccountStorage,
  readAccountRecords,
  unlockIfLocked,
  walletEntries,
} from "../support/browser"
import { CHAIN_READ_POLL, mineBlocks, pacedMiner } from "../support/chain"
import {
  fundSipaAddress,
  fundWalletBalance,
  injectWallet,
  signedRegistrationFloor,
} from "../support/l1"
import { onboard, pendingRegistrationRecord, storedRegistrationTerms } from "../support/onboarding"
import { navigateTo, pollBalance, waitForDepositAddress, walletBalance } from "../support/wallet"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
const SANDBOX_ENV_DIR = resolve(REPO_ROOT, "packages/tooling/sandbox-env")
const LOG_DIR = resolve(REPO_ROOT, "packages/web-wallet/test-results/frozen-two-rollup-qa")
const MANIFEST_URL = "http://localhost:8083/oxide/sandbox.json"
const SOURCE_NODE = "http://localhost:8080"
const DESTINATION_NODE = "http://localhost:8081"
const DESTINATION_ADMIN = "http://localhost:8881"
const FUND_AMOUNT = 100n * 10n ** 18n
const LINK_AMOUNT = 20n * 10n ** 18n
/** What the unbroadcast registration leaves on A, over its floor. */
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
    // The least the chain takes, so the registration leaves nothing a refund could move.
    await onboard(emptyPage, emptyHandle, 2_400_000, {
      fund: async (address) =>
        fundSipaAddress(
          address,
          await signedRegistrationFloor(await storedRegistrationTerms(emptyPage)),
        ),
    })
    // What the registration leaves stays as notes no frozen refund batch can afford: nothing on A
    // can move.
    await pollBalance(emptyPage, 240_000).toBeGreaterThan(0.01)
    stamp(`onboarded the empty account @${emptyHandle}, $${await walletBalance(emptyPage)} left`)
    // A registration swept with no `SIPA` event: its broadcast never reaches A, and the account
    // sweeps it from L1 itself. What the fee leaves is a deposit on A that no event announces.
    const stuckHandle = `st${Date.now().toString(36)}`
    const stuckContext = await browser.newContext({ ...devices["Desktop Chrome"], baseURL })
    contexts.push(stuckContext)
    const stuckPage = await stuckContext.newPage()
    forwardBrowserProblems(stuckPage, "stuck")
    const stuckAuthenticator = await addVirtualAuthenticator(stuckContext, stuckPage)
    await injectWallet(stuckPage)
    await failSourceSends(stuckContext)
    await onboard(stuckPage, stuckHandle, 2_400_000, {
      broadcast: false,
      fund: async (address) =>
        fundSipaAddress(
          address,
          (await signedRegistrationFloor(await storedRegistrationTerms(stuckPage))) +
            STUCK_REMAINDER,
        ),
      sweep: (address) => sweepByHand(stuckPage, l1, address as Address),
    })
    const stuckSipa = (await pendingRegistrationRecord(stuckPage))!
    expect(stuckSipa.broadcast).toBe(false)
    const stuckDeposit = await sweptDeposit(l1, stuckSipa.sipaAddress as Address)
    stamp(
      `@${stuckHandle} swept its unbroadcast registration ${stuckSipa.sipaAddress}: ` +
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
    // An ordinary SIPA deposit nothing spends before the freeze: it refunds as a frozen deposit.
    run("fund-sipa", `pnpm oxide:sandbox:fund-sipa --tag ${handle} --amount 10`, {
      AZTEC_NODE_URL: SOURCE_NODE,
    })
    const fundedSipa = sipaFunded("fund-sipa")
    stamp(`unspent deposit swept on A from ${fundedSipa}`)
    // Two more, so the run proves and sends several later batches.
    const moreSipas: Address[] = []
    for (const n of [2, 3]) {
      run(`fund-sipa-${n}`, `pnpm oxide:sandbox:fund-sipa --tag ${handle} --amount 10`, {
        AZTEC_NODE_URL: SOURCE_NODE,
      })
      moreSipas.push(sipaFunded(`fund-sipa-${n}`))
    }
    stamp(`two more deposits swept on A from ${moreSipas.join(", ")}`)
    // OX-2003: a deposit too small for any refund batch stays on A.
    run("fund-sipa-tiny", `pnpm oxide:sandbox:fund-sipa --tag ${handle} --amount 0.3`, {
      AZTEC_NODE_URL: SOURCE_NODE,
    })
    const tinySipa = sipaFunded("fund-sipa-tiny")
    stamp(`tiny deposit swept on A from ${tinySipa}`)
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
    const entryA = oxideManifestEntries(JSON.parse(readFileSync(HISTORIC_MANIFEST, "utf8")))[0]!
    const portalA = entryA.portal as Address
    // Runbook §6c step 5: A's funds move only through B's migration feature for A.
    run("migration-feature", `pnpm oxide:sandbox:migration-feature --source-portal ${portalA}`, {})
    stamp(`deployed B's migration feature for ${portalA}`)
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

    // The unbroadcast registration's deposit, first after the cutover: 1 Choose counts it on A, and
    // the upgrade refunds it to B.
    stops.push(watchAnalyticsPrompt(stuckPage, analyticsPrompts))
    await stuckPage.goto("/")
    const choose = stuckPage.getByTestId("cutover-choose")
    await expect(choose).toBeVisible({ timeout: 600_000 })
    const stuckAmount = stuckDeposit.args.amount
    const chosenBalance = async () =>
      Number(
        (await choose.locator(".ww-cutover__balance-total").innerText()).replace(/[^0-9.]/g, ""),
      )
    await expect
      .poll(async () => Math.abs((await chosenBalance()) - Number(formatUnits(stuckAmount, 18))), {
        timeout: 300_000,
      })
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

    // The unannounced deposit: the upgrade leaves it on A. Settings refunds it to a pasted address,
    // and the account's L1 wallet pays the gas.
    stops.push(watchAnalyticsPrompt(strandedPage, analyticsPrompts))
    await strandedPage.goto("/")
    const strandedFrom = await l1.getBlockNumber()
    // Home's banner offers the upgrade once the check leaves the account on Home.
    await strandedPage.getByTestId("upgrade-banner").click({ timeout: 900_000 })
    await expect(strandedPage.getByTestId("cutover-move-funds")).toBeVisible({ timeout: 300_000 })
    await confirmUpgrade(strandedPage, [portalB])
    // Any run on A finishes too before the refunds are read.
    await expect
      .poll(
        async () =>
          Object.values(await runRecords(strandedPage)).every((run) => run.phase === "done"),
        { timeout: 3_000_000, intervals: [5_000] },
      )
      .toBe(true)
    const depositRefunds = (from: bigint) =>
      l1.getLogs({
        address: portalA,
        event: REFUND_EVENT,
        args: { flow: FROZEN_DEPOSIT_REFUND },
        fromBlock: from,
      })
    expect(await depositRefunds(strandedFrom), "the upgrade found the unannounced deposit").toEqual(
      [],
    )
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
    await navigateTo(strandedPage, "Settings")
    await strandedPage.getByText("Recover a Deposit", { exact: true }).click()
    const form = strandedPage.getByRole("dialog", { name: "Recover a deposit token" })
    await form.getByLabel("Deposit address").fill(strandedSipa)
    await form.getByLabel("Token address").fill(tokenA)
    await form.getByRole("switch").click()
    await form.getByRole("button", { name: "Continue" }).click()
    const strandedAmount = strandedDeposit.args.amount
    const refundSheet = strandedPage.getByRole("dialog", { name: "Refund a v5 deposit" })
    await expect(refundSheet).toContainText(formatUnits(strandedAmount, 18), { timeout: 600_000 })
    await refundSheet.getByLabel("Send to").fill(PASTED_RECIPIENT)
    const connect = refundSheet.getByRole("button", { name: "Connect wallet to pay gas" })
    if (await connect.isVisible().catch(() => false)) {
      await connect.click()
      await strandedPage.getByRole("button", { name: "Rabby Wallet" }).first().click()
    }
    await refundSheet.getByRole("button", { name: "Refund", exact: true }).click()
    await expect(strandedPage.getByRole("dialog", { name: "Deposit refunded" })).toBeVisible({
      timeout: 1_200_000,
    })
    expect((await depositRefunds(refundFrom)).map((log) => log.args.executionAmount)).toEqual([
      strandedAmount,
    ])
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
    await page.addInitScript(approvalGate, {
      refuseNth: process.env.QA_REFUSE_SECOND === "1" ? 2 : 0,
      // Closes the dialog as the last approval is given, while its proof is still building.
      closeAfterNth: process.env.QA_CLOSE_PREPARING === "1" ? 6 : 0,
      holdAfterNth: process.env.QA_RELOAD_PREPARING === "1" ? 2 : 0,
    })
    const before = await assertionCount(authenticator)
    await page.goto("/")
    const modal = page.getByTestId("migration-detected-modal")
    const banner = page.getByTestId("upgrade-banner")
    // OX-2160: Home offers the upgrade on its banner; nothing opens by itself.
    await expect(banner).toContainText("Upgrade to keep using zk.money", { timeout: 600_000 })
    expect(await assertionCount(authenticator)).toBe(before)
    stamp("stayed signed in across the cutover with no passkey prompt")
    await expect(modal).toHaveCount(0)
    // OX-2170: every action asks to upgrade first, titled for it (Figma 12709:37036).
    await navigateTo(page, "Send")
    await expect(modal).toContainText("Upgrade to send", { timeout: 300_000 })
    await expect(page).not.toHaveURL(/\/send$/)
    await modal.getByRole("button", { name: "Maybe later" }).click()
    await expect(modal).toHaveCount(0)
    stamp("Send asked to upgrade first")
    await openUpgrade(page)
    stamp(
      `signed in with ${
        (await assertionCount(authenticator)) - before
      } passkey prompt(s); the banner opened the upgrade`,
    )
    const shown = (await modal.textContent())?.replace(/\s+/g, " ") ?? ""
    console.log(`[qa] modal: ${shown.slice(0, 600)}`)
    await page.screenshot({ path: logPath("modal-before.png") })
    // OX-2000, OX-2159: Home counts the notes, every deposit and the open link (OX-1985) on A; the
    // sheet names the tiny deposit apart, and shows neither the amount nor a fee.
    const [sweep] = await sweeps(l1, fundedSipa)
    const moreSweeps = await Promise.all(
      moreSipas.map(async (sipa) => (await sweeps(l1, sipa))[0]!),
    )
    const [tinySweep] = await sweeps(l1, tinySipa)
    const dai = (amount: bigint) => Number(formatUnits(amount, 18))
    const frozenAmounts = [sweep!, ...moreSweeps].map((s) => s.args.amount!)
    const onA =
      notesOnA +
      dai(
        [
          ...frozenAmounts,
          unprocessedSweep.args.amount!,
          tinySweep!.args.amount!,
          LINK_AMOUNT,
        ].reduce((a, b) => a + b, 0n),
      )
    await expect
      .poll(async () => Math.abs((await walletBalance(page)) - onA), { timeout: 60_000 })
      .toBeLessThan(0.02)
    expect(shown).not.toMatch(/Amount\s*\$/)
    expect(shown).not.toMatch(/fee/i)
    const tinyLine = `$${dai(tinySweep!.args.amount!).toFixed(2)} too small to move`
    expect(shown).toContain(`Also there: ${tinyLine}`)
    // OX-2138: the sheet names the approvals: the record update, the notes and each of the four
    // deposits. The link's refund asks none.
    const approvalsShown = Number(shown.match(/Approvals\s*(\d+)/)?.[1])
    expect(approvalsShown).toBe(6)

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
    // OX-2136: the browser answers a passkey request only while the run is preparing, as Chrome
    // refuses one with no user activation; the click opens that window.
    await page.evaluate(() => ((window as unknown as QaWindow).__approvalGate.armed = true))
    await modal.getByRole("button", { name: "Upgrade now" }).click()
    stamp("clicked Upgrade now")
    let lastNote = ""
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
    let continued = false
    // What each checkpoint saw, asserted once the run is done.
    const checks: {
      preparingReload?: { leave: number; label: string | null }
      closed?: { phase?: string; bootstrapTx?: string }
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
          // A reload while approving asks before leaving, and asks again only for what is left.
          // The gate holds the third prompt: the record update and A's notes are approved.
          if (
            process.env.QA_RELOAD_PREPARING === "1" &&
            !checks.preparingReload &&
            funds?.phase === "preparing" &&
            (funds.approvals?.approved ?? 0) >= 1
          ) {
            const leave = await reload(banner)
            await openUpgrade(page)
            await page.evaluate(() => ((window as unknown as QaWindow).__approvalGate.armed = true))
            const resume = modal.getByRole("button", { name: /^Continue approving/ })
            const label = await resume.textContent()
            await resume.click()
            checks.preparingReload = { leave, label }
            stamp(`reloaded while approving: ${label}`)
            return now
          }
          // Closed during the last proof: nothing is published, and the next press asks nothing.
          if (
            process.env.QA_CLOSE_PREPARING === "1" &&
            !checks.closed &&
            (await approvals()).granted >= 6
          ) {
            await expect(modal).toBeHidden({ timeout: 60_000 })
            await page.waitForTimeout(15_000)
            const stopped = await runs()
            await openUpgrade(page)
            await modal.getByRole("button", { name: "Continue upgrade" }).click()
            checks.closed = {
              phase: stopped.funds?.phase,
              bootstrapTx: stopped.registration?.bootstrapTx,
            }
            stamp(`closed during the last proof: ${stopped.funds?.phase}`)
            return now
          }
          // Every batch is sent: once the bell frees the tab, a reload finishes the run on its own.
          if (now === "arriving" && !checks.arrivingReload) {
            await expect(
              page.getByRole("button", { name: /^Notifications, keep this tab open/ }),
            ).toHaveCount(0, { timeout: 60_000 })
            const leave = await reload(page.getByRole("button", { name: "Notifications" }))
            checks.arrivingReload = { leave }
            stamp("reloaded at arriving")
            return now
          }
          if (await modal.isVisible()) {
            const alert = modal.getByRole("alert")
            // The refused second approval: one press continues, asking only for what is left.
            if (
              process.env.QA_REFUSE_SECOND === "1" &&
              !continued &&
              (await alert.count()) &&
              (await approvals()).refused === 1
            ) {
              continued = true
              stamp(`refused: ${await alert.first().textContent()}`)
              // The record update is approved: A's run asks again from its notes, the first of five.
              await modal.getByRole("button", { name: "Continue approving (1 of 5)" }).click()
              return now
            }
            if (await alert.count()) return `alert: ${await alert.first().textContent()}`
            const note = (await modal.locator(".ww-migration__note").allTextContents()).join(" | ")
            if (note !== lastNote) {
              lastNote = note
              stamp(`modal: ${note.slice(0, 300)}`)
            }
          }
          return phase()
        },
        { timeout: 3_000_000, intervals: [5_000] },
      )
      .toMatch(/^(done|alert)/)
    expect(await phase()).toBe("done")
    const prompts = (await assertionCount(authenticator)) - promptsBefore
    stamp(
      `migration settled in ${Math.round(
        (Date.now() - migrateStart) / 1000,
      )}s with ${prompts} passkey prompt(s)`,
    )
    // Each approval the sheet named, asked for once, all while preparing.
    expect(prompts - unlockPrompts).toBe(approvalsShown)
    // The tab is bound until every batch is sent, and free after.
    expect(checks.arrivingReload).toEqual({ leave: 0 })
    if (process.env.QA_RELOAD_PREPARING === "1")
      expect(checks.preparingReload).toEqual({ leave: 1, label: "Continue approving (2 of 5)" })
    if (process.env.QA_CLOSE_PREPARING === "1")
      expect(checks.closed).toEqual({ phase: "preparing", bootstrapTx: undefined })
    expect(await approvals()).toEqual({
      granted: 6,
      refused: process.env.QA_REFUSE_SECOND === "1" ? 1 : 0,
    })
    await page.screenshot({ path: logPath("modal-after.png") })
    console.log(
      `[qa] final modal: ${(await modal.textContent().catch(() => ""))
        ?.replace(/\s+/g, " ")
        .slice(0, 600)}`,
    )

    await navigateTo(page, "Home")
    // The notes, about $80, the four $10 deposits and the $20 link, less the tips and fees.
    await pollBalance(page, 1_200_000).toBeGreaterThan(119)
    stamp("balance on B")
    // With the upgrade done, and the wallet past its last check, Send opens.
    await expect(page.getByTestId("upgrade-banner")).toHaveCount(0, { timeout: 600_000 })
    await navigateTo(page, "Send")
    await expect(page).toHaveURL(/\/send$/, { timeout: 300_000 })
    await expect(modal).toHaveCount(0)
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

    // OX-2142: one Upgrade row lists every batch, complete once each has arrived.
    await navigateTo(page, "Activity")
    const upgradeRow = page.getByRole("button", { name: "Open upgrade details" })
    await expect(upgradeRow).toHaveCount(1)
    await expect(upgradeRow).toContainText("6 transfers", { timeout: 600_000 })
    await upgradeRow.click()
    await expect(page.getByTestId("upgrade-legs").getByRole("button")).toHaveCount(6)
    await page.screenshot({ path: logPath("upgrade-legs.png") })
    await page.keyboard.press("Escape")
    stamp("one Upgrade row with its six batches")

    await page.reload()
    const bell = page.getByRole("button", { name: "Notifications" })
    await unlockIfLocked(page, bell, 240_000)
    await page.waitForTimeout(60_000)
    await expect(page.getByTestId("migration-detected-modal")).toHaveCount(0)
    stamp("no prompt after reload")
    // OX-2003: only the tiny deposit is left, as a notification that opens the dialog's list.
    await expect
      .poll(() => residualsRow(page), { timeout: 300_000 })
      .toMatchObject({
        description: tinyLine,
      })
    await bell.click()
    await page.locator(".ww-notifications__row", { hasText: tinyLine }).click()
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

    // OX-2061: the empty account lands on rollup 2 still signed in and sees the funded sheet. Its upgrade
    // is the record update alone: one approval and no deposit.
    stops.push(watchAnalyticsPrompt(emptyPage, analyticsPrompts))
    await emptyPage.goto("/")
    const emptyModal = emptyPage.getByTestId("migration-detected-modal")
    const emptyBanner = emptyPage.getByTestId("upgrade-banner")
    await expect(emptyBanner).toContainText("Upgrade to keep using zk.money", { timeout: 600_000 })
    await openUpgrade(emptyPage)
    await expect(emptyModal).toContainText("Upgrade to a faster zk.money", { timeout: 600_000 })
    await expect(emptyModal).toContainText("Approvals 1", { timeout: 300_000 })
    const emptyShown = (await emptyModal.textContent()) ?? ""
    expect(emptyShown).not.toMatch(/deposit|fee/i)
    await emptyPage.screenshot({ path: logPath("empty-registration.png") })
    await emptyModal.getByRole("button", { name: "Maybe later" }).click()
    // Every action asks for the upgrade first (Figma 12709:37036).
    await navigateTo(emptyPage, "Send")
    await expect(emptyModal).toContainText("Upgrade to send", { timeout: 300_000 })
    await expect(emptyPage).not.toHaveURL(/\/send$/)
    stamp("the empty account's Send asks it to upgrade its tag")
    const emptyPromptsBefore = await assertionCount(emptyAuthenticator)
    await emptyModal.getByRole("button", { name: "Upgrade now" }).click()
    const emptyPhase = async () =>
      (await runRecords(emptyPage))[portalB.toLowerCase()]?.phase ?? "running"
    const mineEmpty = pacedMiner()
    await expect
      .poll(
        async () => {
          await mineEmpty()
          return emptyPhase()
        },
        { timeout: 1_800_000, intervals: CHAIN_READ_POLL.intervals },
      )
      .toBe("done")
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
  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill(amount)
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByRole("button", { name: "Create paylink" })).toBeEnabled({
    timeout: 180_000,
  })
  await page.getByRole("button", { name: "Create paylink" }).click()
  await raceErrorModal(page, "Date created", 600_000)
  const mine = pacedMiner()
  await expect
    .poll(
      async () => {
        await mine()
        const rows = await readAccountRecords<{ kind?: string; status: string }>(page, "activity")
        return rows.find((row) => row.kind === "paylink-create")?.status
      },
      { timeout: 600_000, intervals: CHAIN_READ_POLL.intervals },
    )
    .toBe("success")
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

/** The "Funds on an old version" entry, as the bell lists it; a dismissed entry is not listed. */
async function residualsRow(
  page: Page,
): Promise<{ title: string; description: string } | undefined> {
  return (await bellEntries(page)).find((entry) => entry.title === "Funds on an old version")
}

interface RunRecord {
  phase?: string
  bootstrapTx?: string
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
  const records = await readAccountStorage<
    Record<string, { scope: string; tokenAddress: string; balance: string }>
  >(page, "@obsidion/balances/records")
  const record = Object.values(records ?? {}).find(
    (r) => !r.scope.includes("/old/") && r.tokenAddress.toLowerCase() === token.toLowerCase(),
  )
  return record && BigInt(record.balance)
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
 * refuses the `refuseNth` request once armed. A refusal is the `NotAllowedError` Chrome gives a
 * request with no user activation.
 */
function approvalGate({
  refuseNth,
  closeAfterNth,
  holdAfterNth,
}: {
  refuseNth: number
  closeAfterNth: number
  /** Leaves the prompt after this many unanswered, once per tab, until the page reloads. */
  holdAfterNth: number
}) {
  const gate = { armed: false, closed: false, refuseNth, granted: 0, refused: 0, asked: 0 }
  ;(window as unknown as QaWindow).__approvalGate = gate
  const held = sessionStorage.getItem("qa-approval-held") === "1"
  const get = navigator.credentials.get.bind(navigator.credentials)
  const stub = async (options?: CredentialRequestOptions) => {
    if (gate.armed && !held && holdAfterNth && gate.granted >= holdAfterNth) {
      sessionStorage.setItem("qa-approval-held", "1")
      return new Promise<never>(() => {})
    }
    if (gate.armed && (gate.closed || ++gate.asked === gate.refuseNth)) {
      gate.refused++
      throw new DOMException(
        "The operation either timed out or was not allowed.",
        "NotAllowedError",
      )
    }
    const credential = await get(options)
    if (gate.armed) gate.granted++
    if (gate.armed && gate.granted === closeAfterNth) {
      setTimeout(() => {
        const dialog = document.querySelector('[data-testid="migration-detected-modal"]')
        dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      }, 0)
    }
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

/** Fails the context's sends to A, so its SIPA broadcasts never land. */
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
 * A deposit address whose broadcast never lands, with the context's sends to A failing. The pool
 * holds at most one address broadcast earlier, and the first view takes it, so the second view
 * derives one.
 */
async function unannouncedDepositAddress(page: Page): Promise<Address> {
  let sipa: Address | undefined
  for (let view = 0; view < 2; view++) {
    // The screen keeps its address while mounted.
    await navigateTo(page, "Home")
    await navigateTo(page, "Deposit")
    sipa = (await waitForDepositAddress(page)) as Address
  }
  return sipa!
}

/** Confirms the upgrade on its sheet and taps each passkey prompt until both runs are done. */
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
  const sweepManually = page.getByRole("button", { name: "Sweep manually" })
  await expect(async () => {
    if (await page.getByRole("dialog").count()) await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "Open deposit details" }).first().click()
    await expect(sweepManually).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout: 300_000, intervals: [5_000] })
  await sweepManually.click()
  const sheet = page.getByRole("dialog").filter({ hasText: "Sweep now" }).last()
  const connect = sheet.getByRole("button", { name: "Connect wallet" })
  if (await connect.isVisible().catch(() => false)) {
    await connect.click()
    await page.getByRole("button", { name: "Rabby Wallet" }).first().click()
  }
  await sheet.getByRole("button", { name: "Sweep now" }).click({ timeout: 120_000 })
  await expect
    .poll(async () => (await sweeps(l1, sipa)).length, { timeout: 300_000, intervals: [2_000] })
    .toBe(1)
  // The detail and its sheet close one Escape at a time.
  await expect(async () => {
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 1_000 })
  }).toPass({ timeout: 30_000 })
  await navigateTo(page, "Home")
}

/** Home's banner opens the upgrade dialog: it never opens by itself (OX-2160). */
async function openUpgrade(page: Page) {
  await page.getByTestId("upgrade-banner").click({ timeout: 600_000 })
  await expect(page.getByTestId("migration-detected-modal")).toBeVisible({ timeout: 60_000 })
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
