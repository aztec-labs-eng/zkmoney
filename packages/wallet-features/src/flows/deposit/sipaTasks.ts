import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Address } from "viem"
import {
  deploymentScanRange,
  bestEffort,
  claimSipaDeposits,
  createTurn,
  createResolverPassReads,
  createResolverWindow,
  derived,
  ensureDirectMigrationDepositRecords,
  loadRecords,
  scanSipaDeposits,
  RESOLVER_SLOTS,
  SELF_SLOTS,
  selfSipaResolverKeys,
  stopIfAborted,
  task,
  type UpgradeActivity,
  within,
  liveStore,
  memoryStore,
  type CatchUp,
  type Database,
  type Milestones,
  type ReadonlyStore,
  type SipaClaimResult,
  type SipaDeposit,
  type SipaDeposits,
  type SipaScanResult,
  type SipaRow,
  type Task,
  type Service,
  type Page,
  type ChainReads,
  type TokenServices,
  l1PublicClient,
  requireTupleField,
  pinnedToken,
  railRows,
  windowKeys,
  type ResolverDeployments,
  type SipaDiscovery,
  type SipaKeys,
  type openSipaDiscovery,
  type openSipaKeys,
  type RegistrationReads,
} from "@obsidion/front-core/headless"
import {
  migrationDirectCommitment,
  SipaSelfResolver,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import type { SpotHolding } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { registrationScheduleForSipa } from "../registration/registrationDetection"
import { l2TokenService } from "../../token/l2TokenService"
import type { createSipaAddresses } from "./sipaAddresses"
import type { fundDeposit, FundDepositParams } from "./fundDeposit"

const WATCH_MS = 4_000
const ACTIVE_MS = 12_000
const IDLE_MS = 60_000

export function createClaimSweepReporter(
  since: number,
): (records: readonly SipaDeposit[]) => SipaDeposit[] {
  const seen = new Set<string>()
  return (records) =>
    records.filter((r) => {
      if (r.phase !== "claimed" || seen.has(r.sipaAddress)) return false
      seen.add(r.sipaAddress)
      return r.endTime !== undefined && r.endTime >= since
    })
}

export function sweptAssets(
  record: Pick<SipaDeposit, "sweeps">,
  holdings: readonly (Pick<SpotHolding, "id"> & { held: Pick<SpotHolding["held"], "portal"> })[],
): string[] {
  const assetOf = (portal: string | undefined) =>
    holdings.find(({ held }) => held.portal.toLowerCase() === portal?.toLowerCase())?.id ?? "main"
  const assets = new Set((record.sweeps ?? []).map(({ portal }) => assetOf(portal)))
  return assets.size > 0 ? [...assets] : ["main"]
}

export function createSyncFailureReporter(): (failed: number) => boolean {
  let failing = false
  return (failed) => {
    const report = failed > 0 && !failing
    failing = failed > 0
    return report
  }
}

export function passQueue() {
  const turn = createTurn()
  return <T>(label: string, signal: AbortSignal | undefined, pass: () => Promise<T>): Promise<T> =>
    turn(() => {
      stopIfAborted(signal, label)
      return pass()
    })
}

export interface SipaPipelineDeps {
  store: SipaDeposits
  registrations: RegistrationReads
  db: Pick<Database, "get" | "write">
  wallet: Service<ObsidionWallet>
  keys: Service<SipaKeys>
  discovery: () => Service<SipaDiscovery>
  deployments: ResolverDeployments
  account: Service<ObsidionAccount>
  token: Service<TokenService>
  milestones: Pick<Milestones, "mark" | "progress">
  visible: ReadonlyStore<boolean>
  catchUp: CatchUp
  custody: ReadonlyStore<boolean>
  refreshBalance(): Promise<void>
  wakeBroadcasts(): void
  upgrades: Pick<UpgradeActivity, "directBatches">
  page: Pick<Page, "config" | "chain" | "now" | "platform"> & {
    chain: Pick<ChainReads, "spotHoldings">
    tokenServices: TokenServices
  }
}

async function railInputs(page: SipaPipelineDeps["page"], store: SipaDeposits, networkId: string) {
  const { config } = page
  const tuple = await page.chain.oxideTuple.read()
  const [meta, rows] = await Promise.all([pinnedToken(page, tuple), railRows(page)])
  await store.stampSweepRows(networkId, {
    portal: requireTupleField(tuple, "portal") as Address,
    l2Token: requireTupleField(tuple, "l2Token"),
    token: meta,
  })
  return { config, tuple, rows }
}

export function sipaPipeline(deps: SipaPipelineDeps) {
  const { store } = deps
  const shown = memoryStore(false)
  const watched = derived([shown.readonly, deps.custody], (screen, custody) => screen || custody)
  const l1Interval = derived([shown.readonly], (screen) => (screen ? WATCH_MS : ACTIVE_MS))
  const observedAt = memoryStore<number | undefined>(undefined)
  const chainTime = memoryStore<number | undefined>(undefined)
  const window = createResolverWindow(RESOLVER_SLOTS)
  const passReads = createResolverPassReads()
  const ownWindow = createResolverWindow(SELF_SLOTS)
  const chainNow = () => chainTime.get() ?? deps.page.now()
  const scanFailed = memoryStore<number | undefined>(undefined)
  const scanComplete = memoryStore(false)
  const reportSweeps = createClaimSweepReporter(deps.page.now())
  const reportFailures = createSyncFailureReporter()
  const oneAtATime = passQueue()

  const scanDeps = (
    wallet: ObsidionWallet,
    keys: SipaKeys,
    recipient: AztecAddress,
    inputs: Awaited<ReturnType<typeof railInputs>>,
  ) => {
    const publicClient = l1PublicClient(inputs.config)
    return {
      publicClient,
      wallet,
      node: wallet.node,
      masterNullifierHidingKey: keys.nullifierHidingKey,
      store,
      db: deps.db,
      tuple: inputs.tuple,
      recipient,
      stealthPublicKey: keys.stealthKey.publicKey,
      recoveryAccount: keys.recoveryAccount,
      rows: inputs.rows,
      l1ChainId: inputs.config.l1ChainId,
      networkId: wallet.networkId,
      registrationScheduleFor: (sipa: string) =>
        registrationScheduleForSipa(deps.registrations, sipa),
      historyStartBlock: async (head: bigint) =>
        (await deploymentScanRange(publicClient, inputs.tuple, head)).fromBlock,
      txAmountCap: (row: SipaRow) => deps.page.chain.txAmountCap(row.portal).read(),
      now: deps.page.now,
    }
  }

  const claimDeps = (
    wallet: ObsidionWallet,
    recipient: AztecAddress,
    inputs: { tuple: OxideEnvTuple; rows: readonly SipaRow[] },
    tokenServiceFor?: (
      l2Token: string,
    ) => Promise<Pick<TokenService, "storeSweptDeposit" | "getTokenContract">>,
  ) => ({
    store,
    wallet,
    node: wallet.node as never,
    recipient,
    tuple: inputs.tuple,
    rows: inputs.rows,
    tokenServiceFor,
    now: deps.page.now,
  })

  const resolverCandidates = async (keys: SipaKeys, signal: AbortSignal) => {
    return passReads(
      await window(
        windowKeys(keys),
        await deps.deployments(keys).read(signal),
        await loadRecords(store.view),
        chainNow(),
      ),
    )
  }

  const discoverDirectDeposits = async (
    keys: SipaKeys,
    networkId: string,
    inputs: Awaited<ReturnType<typeof railInputs>>,
  ) => {
    const recipient = keys.recipient
    const selfResolver = new SipaSelfResolver(selfSipaResolverKeys(keys.msk))
    await ensureDirectMigrationDepositRecords({
      store,
      now: deps.page.now,
      batches: async () =>
        (
          await deps.upgrades.directBatches()
        ).filter((batch) =>
          batch.run.toLowerCase().endsWith(`/${recipient.toString().toLowerCase()}`),
        ),
      rows: inputs.rows,
      destinationPortal: (batch) => batch.run.split("/")[1] as Address | undefined,
      recipient: recipient.toString(),
      l1ChainId: inputs.config.l1ChainId,
      networkId,
      secret: (direct) =>
        migrationDirectCommitment(
          { selfResolver, recipient, recoveryAccount: keys.recoveryAccount },
          direct.day,
          direct.nonce,
        ),
    })
  }

  const claim: Task = task("sipaClaim", {
    needs: { wallet: deps.wallet, keys: deps.keys, account: deps.account, token: deps.token },
    after: { firstBalance: true },
    every: ACTIVE_MS,
    whenHidden: ACTIVE_MS,
    backoff: { baseMs: 12_000, maxMs: 300_000 },
    async run({ wallet, keys, account, token, signal }) {
      const result: SipaClaimResult = await within(
        oneAtATime("sipaClaim", signal, async () => {
          const inputs = await railInputs(deps.page, store, wallet.networkId)
          const pinnedL2Token = requireTupleField(inputs.tuple, "l2Token").toLowerCase()
          return claimSipaDeposits({
            ...claimDeps(wallet, keys.recipient, inputs, (l2Token) =>
              l2Token.toLowerCase() === pinnedL2Token
                ? Promise.resolve(token)
                : l2TokenService(deps.page, account, l2Token),
            ),
            refreshBalance: deps.refreshBalance,
            onProgress: (done, total) => deps.milestones.progress("deposits", done, total),
            signal,
          })
        }),
        "sipaClaim",
        { signal },
      )
      if (result.failed > 0) console.warn("[sipa] claim run left", result.failed, "sweep(s)")
      const scanFailures = scanFailed.get()
      if (scanFailures === 0 && result.failed === 0) deps.milestones.mark("depositsReplayed")
      if (reportFailures((scanFailures ?? 0) + result.failed))
        deps.page.platform.telemetry.event("action_failed", {
          action: "deposit:sync",
          code: "note_sync_failed",
        })
      const holdings = await bestEffort("unknown", deps.page.chain.spotHoldings.read(signal))
      if (!holdings) return
      for (const r of reportSweeps(await loadRecords(store.view))) {
        for (const asset of sweptAssets(r, holdings)) {
          deps.page.platform.telemetry.event("deposit_swept", {
            duration_ms: r.endTime! - r.startTime,
            asset,
            ...(r.intent === "registration" && { registration: true }),
          })
        }
      }
    },
  })

  const scanPass = async (pass: Parameters<typeof scanSipaDeposits>[0]) => {
    const result = await scanSipaDeposits(pass)
    if (result.republished > 0 || result.resolverFunded > 0) deps.wakeBroadcasts()
    return result
  }

  const observed = (result: SipaScanResult) => {
    if (result.chainTime !== undefined) chainTime.set(result.chainTime)
    observedAt.set(deps.page.now())
  }

  const check: Task = task("sipaCheck", {
    needs: { wallet: deps.wallet, keys: deps.keys },
    when: watched,
    every: l1Interval,
    whenHidden: ACTIVE_MS,
    backoff: { baseMs: 12_000, maxMs: 30_000 },
    async run({ wallet, keys, signal, wake }) {
      const result: SipaScanResult = await within(
        oneAtATime("sipaCheck", signal, async () => {
          const inputs = await railInputs(deps.page, store, wallet.networkId)
          return scanPass({
            ...scanDeps(wallet, keys, keys.recipient, inputs),
            discover: false,
            signal,
          })
        }),
        "sipaCheck",
        { signal },
      )
      observed(result)
      if (result.found > 0) void wake(scan)
    },
  })

  const scan: Task = task("sipaScan", {
    needs: { wallet: deps.wallet, keys: deps.keys },
    after: { firstBalance: true },
    every: ACTIVE_MS,
    whenHidden: ACTIVE_MS,
    backoff: { baseMs: 12_000, maxMs: 300_000 },
    async run({ wallet, keys, signal, wake }) {
      const candidates = deps.visible.get()
        ? bestEffort("scan.incomplete", resolverCandidates(keys, signal))
        : undefined
      await deps.discovery().ready(signal)
      const result: SipaScanResult = await within(
        oneAtATime("sipaScan", signal, async () => {
          const inputs = await railInputs(deps.page, store, wallet.networkId)
          await bestEffort(
            "scan.incomplete",
            discoverDirectDeposits(keys, wallet.networkId, inputs),
          )
          return scanPass({
            ...scanDeps(wallet, keys, keys.recipient, inputs),
            discover: true,
            resolverCandidates: (await candidates) ?? [],
            selfCandidates: (deployment, records, salts) =>
              ownWindow(windowKeys(keys), [deployment], records, chainNow(), salts),
            signal,
          })
        }),
        "sipaScan",
        { signal },
      )
      observed(result)
      scanFailed.set(result.failed)
      scanComplete.set(result.complete)
      if (result.resolverFunded > 0) void wake(scan)
      const end = result.replaying || deps.catchUp.status.get() ? deps.catchUp.begin() : undefined
      try {
        if (end) await wake(claim)
        else void wake(claim)
      } finally {
        end?.()
      }
      return { nextMs: result.active === 0 ? IDLE_MS : ACTIVE_MS }
    },
  })

  return {
    check,
    scan,
    claim,
    scanComplete: scanComplete.readonly,
    passedAt: observedAt.readonly,
    observedAt: liveStore(observedAt.get(), {
      whileSubscribed(set) {
        shown.set(true)
        const off = observedAt.subscribe(() => set(observedAt.get()))
        set(observedAt.get())
        return () => {
          off()
          shown.set(false)
        }
      },
    }),
    async passFor(
      recipient: AztecAddress,
      tokenServiceFor: (
        l2Token: string,
      ) => Promise<Pick<TokenService, "storeSweptDeposit" | "getTokenContract">>,
    ): Promise<{ completed: boolean; scanned?: SipaScanResult; claimed?: SipaClaimResult }> {
      const wallet = deps.wallet.get()
      const keys = deps.keys.get()
      if (wallet.status !== "ready" || keys.status !== "ready") return { completed: false }

      await deps.discovery().ready()
      return oneAtATime("passFor", undefined, async () => {
        const inputs = await railInputs(deps.page, store, wallet.value.networkId)
        const scanned = await scanPass({
          ...scanDeps(wallet.value, keys.value, recipient, inputs),
          discover: true,
        })
        const claimed = await claimSipaDeposits(
          claimDeps(wallet.value, recipient, inputs, tokenServiceFor),
        )
        return { completed: scanned.complete && claimed.complete, scanned, claimed }
      })
    },
    async historyFor(recipient: AztecAddress): Promise<{ completed: boolean }> {
      const wallet = deps.wallet.get()
      const keys = deps.keys.get()
      if (wallet.status !== "ready" || keys.status !== "ready") return { completed: false }

      await deps.discovery().ready()
      return oneAtATime("historyFor", undefined, async () => {
        const inputs = await railInputs(deps.page, store, wallet.value.networkId)
        const scanned = await scanSipaDeposits({
          ...scanDeps(wallet.value, keys.value, recipient, inputs),
          republishes: false,
          discover: true,
        })
        const settled = await claimSipaDeposits(claimDeps(wallet.value, recipient, inputs))
        return { completed: scanned.complete && settled.complete }
      })
    },
  }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    sipaKeys: ReturnType<typeof openSipaKeys> | null
    sipaDiscovery: ReturnType<typeof openSipaDiscovery>
    sipaAddresses: ReturnType<typeof createSipaAddresses> | null
    sipaPipeline: ReturnType<typeof sipaPipeline> | null
    fundDeposit: (params: FundDepositParams) => ReturnType<typeof fundDeposit>
  }
}
