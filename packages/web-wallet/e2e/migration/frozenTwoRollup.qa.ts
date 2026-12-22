import { bridgeUnderlying, oxideManifestEntries } from "@obsidion/core/oxide"
import { execSync, spawn, type ChildProcess } from "node:child_process"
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
import { CHAIN_READ_POLL, mineBlocks, pacedMiner } from "../support/chain"
import {
  connectInjectedWallet,
  fundSipaAddress,
  fundWalletBalance,
  injectWallet,
  signedRegistrationFloor,
} from "../support/l1"
import { onboard, pendingRegistrationRecord, storedRegistrationTerms } from "../support/onboarding"
import {
  navigateTo,
  pollBalance,
  recoverFromSettings,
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
const STUCK_REMAINDER = 10n * 10n ** 18n
const STRANDED_AMOUNT = 5n * 10n ** 18n
const PASTED_RECIPIENT = "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f"
const L1_RPC = "http://127.0.0.1:8545"
const HISTORIC_MANIFEST = resolve(
  REPO_ROOT,
  "packages/backend/config-service/generated/oxide/sandbox.historic.json",
)
const FROZEN_NOTES_REFUND = 1
const FROZEN_DEPOSIT_REFUND = 2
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
    const address = await onboard(page, handle, 2_400_000)
    stamp(`onboarded ${address}`)
    await fundWalletBalance(page, address, FUND_AMOUNT)
    stamp("funded")
    await createPaylink(page, formatUnits(LINK_AMOUNT, 18))
    await pollBalance(page, 240_000).toBeGreaterThanOrEqual(80)
    await pollBalance(page, 240_000).toBeLessThan(Number(formatUnits(FUND_AMOUNT, 18)))
    const notesOnA = await walletBalance(page)
    stamp(`notes materialized on A: $${notesOnA}`)
    const emptyHandle = `em${Date.now().toString(36)}`
    const emptyContext = await browser.newContext({ ...devices["Desktop Chrome"], baseURL })
    contexts.push(emptyContext)
    const emptyPage = await emptyContext.newPage()
    forwardBrowserProblems(emptyPage, "empty")
    const emptyAuthenticator = await addVirtualAuthenticator(emptyContext, emptyPage)
    await onboard(emptyPage, emptyHandle, 2_400_000, {
      fund: async (address) =>
        fundSipaAddress(
          address,
          await signedRegistrationFloor(await storedRegistrationTerms(emptyPage)),
        ),
    })
    await pollBalance(emptyPage, 240_000).toBeGreaterThan(0.01)
    stamp(`onboarded the empty account @${emptyHandle}, $${await walletBalance(emptyPage)} left`)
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
      fund: async (address) => {
        await fundSipaAddress(
          address,
          (await signedRegistrationFloor(await storedRegistrationTerms(stuckPage))) +
            STUCK_REMAINDER,
        )
        await sweepByHand(stuckPage, l1, address as Address)
      },
    })
    const stuckSipa = (await pendingRegistrationRecord(stuckPage))!
    expect(stuckSipa.broadcast).toBe(false)
    const stuckDeposit = await sweptDeposit(l1, stuckSipa.sipaAddress as Address)
    stamp(
      `@${stuckHandle} swept its unbroadcast registration ${stuckSipa.sipaAddress}: ` +
        `${formatUnits(stuckDeposit.args.amount, 18)} at inbox index ${stuckDeposit.args.index}`,
    )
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
    run("fund-sipa", `pnpm oxide:sandbox:fund-sipa --tag ${handle} --amount 10`, {
      AZTEC_NODE_URL: SOURCE_NODE,
    })
    const fundedSipa = sipaFunded("fund-sipa")
    stamp(`unspent deposit swept on A from ${fundedSipa}`)
    const moreSipas: Address[] = []
    for (const n of [2, 3]) {
      run(`fund-sipa-${n}`, `pnpm oxide:sandbox:fund-sipa --tag ${handle} --amount 10`, {
        AZTEC_NODE_URL: SOURCE_NODE,
      })
      moreSipas.push(sipaFunded(`fund-sipa-${n}`))
    }
    stamp(`two more deposits swept on A from ${moreSipas.join(", ")}`)
    run("fund-sipa-tiny", `pnpm oxide:sandbox:fund-sipa --tag ${handle} --amount 0.3`, {
      AZTEC_NODE_URL: SOURCE_NODE,
    })
    const tinySipa = sipaFunded("fund-sipa-tiny")
    stamp(`tiny deposit swept on A from ${tinySipa}`)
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
    await expect(moveFunds).toContainText("Confirm with passkey twice", { timeout: 300_000 })
    await stuckPage.screenshot({ path: logPath("stuck-registration.png") })
    stamp(`@${stuckHandle}'s 1 Choose counts the deposit on A`)
    const stuckFrom = await l1.getBlockNumber()
    const stuckPromptsBefore = await assertionCount(stuckAuthenticator)
    await confirmUpgrade(stuckPage, [portalB, portalA])
    expect((await assertionCount(stuckAuthenticator)) - stuckPromptsBefore).toBe(2)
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

    stops.push(watchAnalyticsPrompt(strandedPage, analyticsPrompts))
    await strandedPage.goto("/")
    const strandedFrom = await l1.getBlockNumber()
    await strandedPage.getByTestId("upgrade-banner").click({ timeout: 900_000 })
    await expect(strandedPage.getByTestId("cutover-move-funds")).toBeVisible({ timeout: 300_000 })
    await confirmUpgrade(strandedPage, [portalB])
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
    await recoverFromSettings(strandedPage, strandedSipa, tokenA, { previousVersion: true })
    const strandedAmount = strandedDeposit.args.amount
    const refundSheet = strandedPage.getByRole("dialog", { name: "Refund a v5 deposit" })
    await expect(refundSheet).toContainText(formatUnits(strandedAmount, 18), { timeout: 600_000 })
    await refundSheet.getByLabel("Send to").fill(PASTED_RECIPIENT)
    await connectInjectedWallet(strandedPage, refundSheet)
    await refundSheet.getByRole("button", { name: "Refund", exact: true }).click()
    await expect(refundSheet.getByText("Deposit refunded")).toBeVisible({ timeout: 1_200_000 })
    expect((await depositRefunds(refundFrom)).map((log) => log.args.executionAmount)).toEqual([
      strandedAmount,
    ])
    expect((await pastedBalance()) - pastedBefore).toBe(strandedAmount)
    stamp(`@${strandedHandle}'s deposit refunded from Settings to ${PASTED_RECIPIENT}`)
    const sideRefundTxs = new Set(
      (await l1.getLogs({ address: portalA, event: REFUND_EVENT, fromBlock: stuckFrom })).map(
        (log) => log.transactionHash,
      ),
    )

    stops.push(watchAnalyticsPrompt(page, analyticsPrompts))
    await page.addInitScript(approvalGate, {
      refuseNth: process.env.QA_REFUSE_SECOND === "1" ? 2 : 0,
      closeAfterNth: process.env.QA_CLOSE_PREPARING === "1" ? 6 : 0,
      holdAfterNth: process.env.QA_RELOAD_PREPARING === "1" ? 2 : 0,
    })
    const before = await assertionCount(authenticator)
    await page.goto("/")
    const modal = page.getByTestId("migration-detected-modal")
    const banner = page.getByTestId("upgrade-banner")
    await expect(banner).toContainText("Upgrade to keep using zk.money", { timeout: 600_000 })
    expect(await assertionCount(authenticator)).toBe(before)
    stamp("stayed signed in across the cutover with no passkey prompt")
    await expect(modal).toHaveCount(0)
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
    const approvalsShown = Number(shown.match(/Approvals\s*(\d+)/)?.[1])
    expect(approvalsShown).toBe(6)

    const leavePrompts: string[] = []
    page.on("dialog", (dialog) => {
      if (dialog.type() !== "beforeunload") return
      leavePrompts.push(lastPhase)
      void dialog.accept()
    })
    let unlockPrompts = 0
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
    await page.evaluate(() => ((window as unknown as QaWindow).__approvalGate.armed = true))
    await modal.getByRole("button", { name: "Upgrade now" }).click()
    stamp("clicked Upgrade now")
    let lastNote = ""
    let lastPhase = ""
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
    const carried = { granted: 0, refused: 0 }
    const approvals = async () => {
      const gate = await page.evaluate(() => {
        const { granted, refused } = (window as unknown as QaWindow).__approvalGate
        return { granted, refused }
      })
      return { granted: carried.granted + gate.granted, refused: carried.refused + gate.refused }
    }
    let continued = false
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
          const { funds } = await runs()
          if (funds && funds.phase !== "preparing" && funds.phase !== "needsAttention")
            await page.evaluate(
              () => ((window as unknown as QaWindow).__approvalGate.closed = true),
            )
          if (
            process.env.QA_RELOAD_PREPARING === "1" &&
            !checks.preparingReload &&
            funds?.phase === "preparing" &&
            (funds.approvals?.approved ?? 0) >= 1
          ) {
            const leave = await reload(banner)
            await openUpgrade(page)
            await page.evaluate(() => ((window as unknown as QaWindow).__approvalGate.armed = true))
            const resume = modal.getByRole("button", { name: "Restart upgrade" })
            const label = await resume.textContent()
            await resume.click()
            checks.preparingReload = { leave, label }
            stamp(`reloaded while approving: ${label}`)
            return now
          }
          if (
            process.env.QA_CLOSE_PREPARING === "1" &&
            !checks.closed &&
            (await approvals()).granted >= 6
          ) {
            await expect(modal).toBeHidden({ timeout: 60_000 })
            await page.waitForTimeout(15_000)
            const stopped = await runs()
            await openUpgrade(page)
            await modal.getByRole("button", { name: "Restart upgrade" }).click()
            checks.closed = {
              phase: stopped.funds?.phase,
              bootstrapTx: stopped.registration?.bootstrapTx,
            }
            stamp(`closed during the last proof: ${stopped.funds?.phase}`)
            return now
          }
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
            if (
              process.env.QA_REFUSE_SECOND === "1" &&
              !continued &&
              (await alert.count()) &&
              (await approvals()).refused === 1
            ) {
              continued = true
              stamp(`refused: ${await alert.first().textContent()}`)
              await modal.getByRole("button", { name: "Restart upgrade" }).click()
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
    expect(prompts - unlockPrompts).toBe(approvalsShown)
    expect(checks.arrivingReload).toEqual({ leave: 0 })
    if (process.env.QA_RELOAD_PREPARING === "1")
      expect(checks.preparingReload).toEqual({ leave: 1, label: "Restart upgrade" })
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
    await pollBalance(page, 1_200_000).toBeGreaterThan(119)
    stamp("balance on B")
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
    for (const amount of frozenAmounts) expect(frozenRefunds).toContain(amount)
    expect(unprocessedRefunds).toEqual([unprocessedSweep.args.amount])
    expect(noteRefunds).toContain(LINK_AMOUNT)
    const refunded = [...noteRefunds, ...frozenRefunds, ...unprocessedRefunds].reduce<bigint>(
      (total, amount) => total + amount!,
      0n,
    )
    await expect
      .poll(() => recordedBalance(page, entryB.l2Token as string), { timeout: 300_000 })
      .toBe(refunded)
    stamp(`B holds exactly what A refunded: ${formatUnits(refunded, 18)}`)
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
    await expect
      .poll(() => residualsRow(page), { timeout: 300_000 })
      .toMatchObject({
        description: tinyLine,
      })
    await bell.click()
    await page.locator(".zkm-notification-row__open", { hasText: tinyLine }).click()
    const list = page.getByTestId("migration-residuals-modal")
    await expect(list).toContainText("can't be moved now")
    await page.waitForTimeout(1_000)
    await page.screenshot({ path: logPath("residuals-list.png") })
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
        } catch {}
      }
    }
  }
})

async function createPaylink(page: Page, amount: string): Promise<void> {
  await openCreatePaymentLink(page)
  await page.getByLabel("Amount", { exact: true }).fill(amount)
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Review" }).click()
  await expect(page.getByRole("button", { name: "Create paylink" })).toBeEnabled({
    timeout: 180_000,
  })
  await page.getByRole("button", { name: "Create paylink" }).click()
  await openCreatedPaylink(page, 600_000)
  const mine = pacedMiner()
  await expect
    .poll(
      async () => {
        await mine()
        const rows = await readAccountRecords<{ kind?: string; status: string }>(page, "transfers")
        return rows.find((row) => row.kind === "paylink-create")?.status
      },
      { timeout: 600_000, intervals: CHAIN_READ_POLL.intervals },
    )
    .toBe("success")
  await page.getByRole("button", { name: "Close" }).click()
  await navigateTo(page, "Home")
}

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

async function residualsRow(
  page: Page,
): Promise<{ title: string; description: string } | undefined> {
  return (await bellEntries(page)).find((entry) => entry.title === "Money on an old version")
}

interface RunRecord {
  phase?: string
  bootstrapTx?: string
  approvals?: { approved: number; total: number }
}

async function runRecords(page: Page): Promise<Record<string, RunRecord>> {
  const records: Record<string, RunRecord> = {}
  for (const [key, value] of Object.entries(await walletEntries(page))) {
    const source = key.match(/\.metadata-migration\/0x[0-9a-f]{40}\/(0x[0-9a-f]{40})\/[^/]+$/i)?.[1]
    if (source) records[source.toLowerCase()] = JSON.parse(value) as RunRecord
  }
  return records
}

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

function approvalGate({
  refuseNth,
  closeAfterNth,
  holdAfterNth,
}: {
  refuseNth: number
  closeAfterNth: number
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

async function failSourceSends(context: BrowserContext) {
  await context.route(
    (url) => url.origin === SOURCE_NODE,
    (route) =>
      /"method":"\w*sendTx"/.test(route.request().postData() ?? "")
        ? route.abort()
        : route.continue(),
  )
}

async function sweptDeposit(l1: PublicClient, sipa: Address) {
  const [sweep] = await sweeps(l1, sipa)
  const [deposit] = parseEventLogs({
    abi: [DEPOSIT_EVENT],
    logs: (await l1.getTransactionReceipt({ hash: sweep!.transactionHash })).logs,
  })
  return deposit!
}

async function unannouncedDepositAddress(page: Page): Promise<Address> {
  let sipa: Address | undefined
  for (let view = 0; view < 2; view++) {
    await navigateTo(page, "Home")
    await navigateTo(page, "Deposit")
    sipa = (await waitForDepositAddress(page)) as Address
  }
  return sipa!
}

async function confirmUpgrade(page: Page, portals: string[]) {
  await page.getByTestId("cutover-move-funds").getByTestId("cutover-confirm-upgrade").click()
  await expect
    .poll(
      async () => {
        const usePasskey = page.getByTestId("cutover-use-passkey")
        if (await usePasskey.isVisible()) await usePasskey.click()
        const all = await runRecords(page)
        return portals.map((portal) => all[portal.toLowerCase()]?.phase)
      },
      { timeout: 3_000_000, intervals: [5_000] },
    )
    .toEqual(portals.map(() => "done"))
}

async function sweepByHand(page: Page, l1: PublicClient, sipa: Address) {
  await page.keyboard.press("Escape")
  await navigateTo(page, "Activity")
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
  await expect(async () => {
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 1_000 })
  }).toPass({ timeout: 30_000 })
  await navigateTo(page, "Home")
}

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
    } catch {}
    await new Promise((done) => setTimeout(done, 3_000))
  }
  throw new Error(`${url} did not come up`)
}
