// Manual QA, not scheduled in CI: runbook §6c end to end, the operator's cutover to a second
// rollup and then the browser flow a user goes through. Needs real refund circuits (§2b step 3)
// and a fresh `pnpm sandbox:down --wipe && pnpm sandbox:up --no-ticker`. Run it with
// `pnpm test:e2e:qa:two-rollup`; `QA_PAUSE=1` runs headed and pauses before teardown, both
// accounts' browsers still open, for a manual pass.
import { oxideManifestEntries } from "@obsidion/core/oxide"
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
  formatUnits,
  http,
  parseAbiItem,
  type Address,
  type PublicClient,
} from "viem"
import {
  addVirtualAuthenticator,
  assertionCount,
  forwardBrowserProblems,
  raceErrorModal,
  readAccountStorage,
  signInPrompt,
  unlockIfLocked,
  walletEntries,
} from "../support/browser"
import { CHAIN_READ_POLL, mineBlocks, pacedMiner } from "../support/chain"
import { fundSipaAddress, fundWalletBalance, signedRegistrationFloor } from "../support/l1"
import { onboard, storedRegistrationTerms } from "../support/onboarding"
import { navigateTo, pollBalance, walletBalance } from "../support/wallet"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
const SANDBOX_ENV_DIR = resolve(REPO_ROOT, "packages/tooling/sandbox-env")
const LOG_DIR = resolve(REPO_ROOT, "packages/web-wallet/test-results/frozen-two-rollup-qa")
const MANIFEST_URL = "http://localhost:8083/oxide/sandbox.json"
const SOURCE_NODE = "http://localhost:8080"
const DESTINATION_NODE = "http://localhost:8081"
const DESTINATION_ADMIN = "http://localhost:8881"
const FUND_AMOUNT = 100n * 10n ** 18n
const LINK_AMOUNT = 20n * 10n ** 18n
const L1_RPC = "http://127.0.0.1:8545"
const HISTORIC_MANIFEST = resolve(
  REPO_ROOT,
  "packages/backend/config-service/generated/oxide/sandbox.historic.json",
)
/** `IExecutor.Flow.FrozenNotesRefund`. */
const FROZEN_NOTES_REFUND = 1
/** `IExecutor.Flow.FrozenDepositRefund`. */
const FROZEN_DEPOSIT_REFUND = 2
/** `IExecutor.Flow.UnprocessedDepositRefund`. */
const UNPROCESSED_DEPOSIT_REFUND = 3
const SWEEP_EVENT = parseAbiItem("event Sweep(uint256 index, uint256 amount)")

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
    // The least the chain takes: the registration leaves only cents.
    await onboard(emptyPage, emptyHandle, 2_400_000, {
      fund: async (address) =>
        fundSipaAddress(
          address,
          await signedRegistrationFloor(await storedRegistrationTerms(emptyPage)),
        ),
    })
    await pollBalance(emptyPage, 240_000).toBeGreaterThan(0.01)
    const emptyOnA = await walletBalance(emptyPage)
    stamp(`onboarded the small account @${emptyHandle}, $${emptyOnA} left`)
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
    // A deposit worth cents: with no fee to clear, it moves like the others.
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
    expect(entryB.updateMetadataSIPAImplementation).toBeTruthy()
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
    stops.push(declineAnalytics(page))
    await page.addInitScript(approvalGate, {
      refuseNth: process.env.QA_REFUSE_SECOND === "1" ? 2 : 0,
      // Closes the dialog as the last approval is given, while its proof is still building.
      closeAfterNth: process.env.QA_CLOSE_PREPARING === "1" ? 7 : 0,
      holdAfterNth: process.env.QA_RELOAD_PREPARING === "1" ? 2 : 0,
    })
    await page.goto("/")
    const modal = page.getByTestId("migration-detected-modal")
    const banner = page.getByTestId("upgrade-banner")
    const logIn = page.getByRole("button", { name: "Log in" })
    await expect(signInPrompt(page).or(logIn).or(banner).first()).toBeVisible({ timeout: 600_000 })
    stamp(`landed signed out at ${new URL(page.url()).pathname}`)
    await page.screenshot({ path: logPath("signed-out.png") })
    if (await logIn.isVisible()) await logIn.click()
    const before = await assertionCount(authenticator)
    // OX-1999: rollup 2's database is empty, and the screen lists the account rollup 1's kept.
    await signInAsListed(page, handle)
    await approveAgainIfAsked(page, banner, stamp)
    // OX-2160: Home offers the upgrade on its banner; nothing opens by itself.
    await expect(banner).toContainText("Faster zk.money available", { timeout: 600_000 })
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
    // sheet shows neither a fee nor the amount, and nothing apart.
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
    expect(shown).not.toContain("network fees")
    expect(shown).not.toContain("too small to move")
    // OX-2138: the sheet names the approvals: the record update, the notes and each of the five
    // deposits. The link's refund asks none.
    const approvalsShown = Number(shown.match(/Approvals\s*(\d+)/)?.[1])
    expect(approvalsShown).toBe(7)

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
    // The durable record settles, whatever the modal shows.
    const phase = async () => {
      // The run's record, not its batches or approvals stored under it.
      const [record] = Object.entries(await walletEntries(page)).filter(
        ([key]) =>
          key.includes(".metadata-migration/") &&
          !key.endsWith(".metadata-migration/runs") &&
          !key.includes("/source/") &&
          !key.includes("/approvals/"),
      )
      return record ? (JSON.parse(record[1]) as { phase?: string }).phase ?? "running" : "running"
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
    const record = async () => {
      const [entry] = Object.entries(await walletEntries(page)).filter(
        ([key]) =>
          key.includes(".metadata-migration/") &&
          !key.endsWith(".metadata-migration/runs") &&
          !key.includes("/source/") &&
          !key.includes("/approvals/"),
      )
      return (
        entry &&
        (JSON.parse(entry[1]) as {
          phase?: string
          bootstrapTx?: string
          approvals?: { approved: number }
        })
      )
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
          if (now !== "running" && now !== "preparing" && now !== "needsAttention")
            await page.evaluate(
              () => ((window as unknown as QaWindow).__approvalGate.closed = true),
            )
          // A reload while approving asks before leaving, and asks again only for what is left.
          // The gate holds the third prompt, so the run waits at two saved approvals.
          if (
            process.env.QA_RELOAD_PREPARING === "1" &&
            !checks.preparingReload &&
            now === "preparing" &&
            ((await record())?.approvals?.approved ?? 0) >= 2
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
            const stopped = await record()
            await openUpgrade(page)
            await modal.getByRole("button", { name: "Continue upgrade" }).click()
            checks.closed = { phase: stopped?.phase, bootstrapTx: stopped?.bootstrapTx }
            stamp(`closed during the last proof: ${stopped?.phase}`)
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
              // The record update's approval is saved: the notes' approval is the second of seven.
              await modal.getByRole("button", { name: "Continue approving (2 of 7)" }).click()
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
      expect(checks.preparingReload).toEqual({ leave: 1, label: "Continue approving (3 of 7)" })
    if (process.env.QA_CLOSE_PREPARING === "1")
      expect(checks.closed).toEqual({ phase: "preparing", bootstrapTx: undefined })
    expect(await approvals()).toEqual({
      granted: 7,
      refused: process.env.QA_REFUSE_SECOND === "1" ? 1 : 0,
    })
    await page.screenshot({ path: logPath("modal-after.png") })
    console.log(
      `[qa] final modal: ${(await modal.textContent().catch(() => ""))
        ?.replace(/\s+/g, " ")
        .slice(0, 600)}`,
    )

    await navigateTo(page, "Home")
    // Everything A held arrives on B. `onA` adds a rounded read, so the two may differ by a cent.
    await expect
      .poll(async () => Math.round(Math.abs((await walletBalance(page)) - onA) * 100), {
        timeout: 1_200_000,
      })
      .toBeLessThanOrEqual(1)
    stamp("balance on B equals A's")
    // With the upgrade done, and the wallet past its last check, Send opens.
    await expect(page.getByTestId("upgrade-banner")).toHaveCount(0, { timeout: 600_000 })
    await navigateTo(page, "Send")
    await expect(page).toHaveURL(/\/send$/, { timeout: 300_000 })
    await expect(modal).toHaveCount(0)
    await navigateTo(page, "Home")
    stamp("Send opens once the upgrade is done")
    const portalA = oxideManifestEntries(JSON.parse(readFileSync(HISTORIC_MANIFEST, "utf8")))[0]!
      .portal as Address
    const refundLogs = (flow?: number) =>
      l1.getLogs({
        address: portalA,
        event: parseAbiItem(
          "event WithdrawalOrRefund(uint8 indexed flow, bytes32 indexed nullifier, address indexed executor, uint256 executionAmount)",
        ),
        args: flow === undefined ? {} : { flow },
        fromBlock: 0n,
      })
    const refunds = async (flow: number) =>
      (await refundLogs(flow)).map((log) => log.args.executionAmount)
    const noteRefunds = await refunds(FROZEN_NOTES_REFUND)
    const frozenRefunds = await refunds(FROZEN_DEPOSIT_REFUND)
    const unprocessedRefunds = await refunds(UNPROCESSED_DEPOSIT_REFUND)
    stamp(`frozen-notes refunds on A: ${noteRefunds.join(", ")}`)
    stamp(`frozen-deposit refunds on A: ${frozenRefunds.join(", ")}`)
    stamp(`unprocessed-deposit refunds on A: ${unprocessedRefunds.join(", ")}`)
    // The portal refunds each deposit's credited amount, which its sweep logged.
    for (const amount of [...frozenAmounts, tinySweep!.args.amount!])
      expect(frozenRefunds).toContain(amount)
    // Every refund pays B's migration executor, which deposits it straight into B.
    const migration = Object.values(
      entryB.features as Record<string, { project: string; contracts: Record<string, string> }>,
    ).find((feature) => feature.project === "migration")!
    const executors = new Set(
      (await refundLogs()).map((log) => log.args.executor!.toLowerCase()),
    )
    expect([...executors]).toEqual([migration.contracts.migrationExecutor!.toLowerCase()])
    // In base units, B's executor deposited exactly what A refunded, with no fee or tip, and the
    // account's balance on B holds all of it.
    const sum = (amounts: bigint[]) => amounts.reduce((a, b) => a + b, 0n)
    const refunded = async () => sum((await refundLogs()).map((log) => log.args.executionAmount!))
    const balanceOnB = async (p: Page) => {
      const records = await readAccountStorage<
        Record<string, { scope: string; tokenAddress: string; balance: string }>
      >(p, "@obsidion/balances/records")
      const record = Object.values(records ?? {}).find(
        (r) =>
          !r.scope.includes("/old/") &&
          r.tokenAddress.toLowerCase() === (entryB.l2Token as string).toLowerCase(),
      )
      return record && BigInt(record.balance)
    }
    const expectParity = async () => {
      const migrated = await l1.getLogs({
        address: migration.contracts.migrationExecutor as Address,
        event: parseAbiItem(
          "event Migrated(uint8 flow, bytes32 indexed recipientCommitment, uint256 migrated, address tipRecipient, uint256 relayerTip)",
        ),
        fromBlock: 0n,
      })
      expect(sum(migrated.map((log) => log.args.migrated!))).toBe(await refunded())
      expect(migrated.every((log) => log.args.relayerTip === 0n)).toBe(true)
    }
    await expectParity()
    const movedFromA = await refunded()
    await expect.poll(() => balanceOnB(page), { timeout: 600_000 }).toBe(movedFromA)
    expect(unprocessedRefunds).toEqual([unprocessedSweep.args.amount])
    // OX-1985: the open link's escrow refunds its note in a batch of its own.
    expect(noteRefunds).toContain(LINK_AMOUNT)

    // OX-2142: one Upgrade row lists every batch, complete once each has arrived.
    await navigateTo(page, "Activity")
    const upgradeRow = page.getByRole("button", { name: "Open upgrade details" })
    await expect(upgradeRow).toHaveCount(1)
    await expect(upgradeRow).toContainText("7 transfers", { timeout: 600_000 })
    await upgradeRow.click()
    await expect(page.getByTestId("upgrade-legs").getByRole("button")).toHaveCount(7)
    await page.screenshot({ path: logPath("upgrade-legs.png") })
    await page.keyboard.press("Escape")
    stamp("one Upgrade row with its seven batches")

    await page.reload()
    const bell = page.getByRole("button", { name: "Notifications" })
    await unlockIfLocked(page, bell, 240_000)
    await page.waitForTimeout(60_000)
    await expect(page.getByTestId("migration-detected-modal")).toHaveCount(0)
    stamp("no prompt after reload")
    // Nothing is left on A to report.
    expect(await residualsRow(page)).toBeUndefined()
    stamp("nothing left on A")

    // The small account signs in on rollup 2: with no fee to clear, the cents its registration left
    // move too, on two approvals (the record update and its notes) and no further click.
    stops.push(declineAnalytics(emptyPage))
    await emptyPage.goto("/")
    const emptyModal = emptyPage.getByTestId("migration-detected-modal")
    const emptyBanner = emptyPage.getByTestId("upgrade-banner")
    const emptyLogIn = emptyPage.getByRole("button", { name: "Log in" })
    await expect(signInPrompt(emptyPage).or(emptyLogIn).or(emptyBanner).first()).toBeVisible({
      timeout: 600_000,
    })
    if (await emptyLogIn.isVisible()) await emptyLogIn.click()
    await signInAsListed(emptyPage, emptyHandle)
    await approveAgainIfAsked(emptyPage, emptyBanner, stamp)
    await expect(emptyBanner).toContainText("Faster zk.money available", { timeout: 600_000 })
    await openUpgrade(emptyPage)
    await expect(emptyModal).toContainText(/Approvals\s*2/, { timeout: 600_000 })
    await expect(emptyModal).not.toContainText("Deposit")
    await expect(emptyModal).not.toContainText("too small to move")
    await emptyPage.screenshot({ path: logPath("small-upgrade.png") })
    const emptyPromptsBefore = await assertionCount(emptyAuthenticator)
    await emptyModal.getByRole("button", { name: "Upgrade now" }).click()
    stamp("the small account clicked Upgrade now")
    const emptyPhase = async () => {
      const [record] = Object.entries(await walletEntries(emptyPage)).filter(
        ([key]) =>
          key.includes(".metadata-migration/") &&
          !key.endsWith(".metadata-migration/runs") &&
          !key.includes("/source/") &&
          !key.includes("/approvals/"),
      )
      return record ? (JSON.parse(record[1]) as { phase?: string }).phase : undefined
    }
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
    expect((await assertionCount(emptyAuthenticator)) - emptyPromptsBefore).toBe(2)
    await navigateTo(emptyPage, "Home")
    await expect
      .poll(async () => walletBalance(emptyPage), { timeout: 1_200_000 })
      .toBe(emptyOnA)
    await expectParity()
    await expect
      .poll(() => balanceOnB(emptyPage), { timeout: 600_000 })
      .toBe((await refunded()) - movedFromA)
    stamp("the small account's upgrade finished on two approvals, its cents on B")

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
}

/**
 * Rollup 2's wallet database asks about analytics again once an account signs in there, possibly
 * under the migration dialog. Declines it whenever it shows, until the returned stop is called.
 */
function declineAnalytics(page: Page): () => void {
  const heading = page.getByRole("heading", { name: "Help improve zk.money" })
  const decline = page.getByRole("button", { name: "No thanks" })
  const timer = setInterval(() => {
    void (async () => {
      if (await heading.isVisible().catch(() => false))
        await decline.dispatchEvent("click", undefined, { timeout: 1_000 }).catch(() => {})
    })()
  }, 1_000)
  return () => clearInterval(timer)
}

/** Signs in from the sign-in screen's row for `handle`, which this browser kept on rollup 1. */
async function signInAsListed(page: Page, handle: string): Promise<void> {
  const row = page.getByRole("button", { name: `Sign in as @${handle}` })
  await expect(row).toBeEnabled({ timeout: 180_000 })
  await row.click()
}

/** The "Funds on an old version" notification, as the store keeps it. */
async function residualsRow(page: Page): Promise<Record<string, unknown> | undefined> {
  const find = (value: unknown): Record<string, unknown> | undefined => {
    if (!value || typeof value !== "object") return undefined
    const record = value as Record<string, unknown>
    if (record.id === "migration:residuals") return record
    for (const child of Object.values(record)) {
      const found = find(child)
      if (found) return found
    }
    return undefined
  }
  return find(await readAccountStorage(page, "@obsidion/app-notifications/records"))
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

/** Home's banner opens the upgrade dialog: it never opens by itself (OX-2160). */
async function openUpgrade(page: Page) {
  await page.getByTestId("upgrade-banner").click({ timeout: 600_000 })
  await expect(page.getByTestId("migration-detected-modal")).toBeVisible({ timeout: 60_000 })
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
