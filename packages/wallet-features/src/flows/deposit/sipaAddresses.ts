/**
 * The account's own deposit addresses: the one writer of `derived` and `shown`. Each view hands out
 * an address nobody was shown, so senders paying this wallet cannot be linked to each other by a
 * shared address: a pooled one broadcast in the background, else a pool fill still proving, else a
 * fresh derivation. `SipaSelfResolver` derives the address from a key only this wallet holds, and
 * the address, its slot and its owed broadcast save in one write before it is handed out; the
 * broadcasts task then proves the broadcast that tells the relayer it exists.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { getAddress, type Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  chainEpochDay,
  deriveSelfSipaSecret,
  epochDay,
  readDepositSIPAImplementation,
  fetchSipaEvents,
  OxideSipaIntent,
  selfSipaNonce,
  sipaFactoryOf,
  SipaSelfResolver,
  type ObsidionWallet,
} from "@obsidion/sdk"
import {
  broadcastJob,
  broadcastJobs,
  deriveSelfSipaKey,
  findOwnSlot,
  findSlot,
  loadRecords,
  RESOLVER_LOOKBACK_DAYS,
  RESOLVER_SLOTS,
  resolverCandidateFields,
  resolverSearchSpan,
  searchResolverNonces,
  type ResolverDeployments,
  SELF_SLOTS,
  selfDeployment,
  selfSipaResolverKeys,
  task,
  WalletError,
  watchJob,
  type After,
  type IdentityView,
  type ReadonlyStore,
  type SipaDeposit,
  type SipaDepositFields,
  type SipaDeposits,
  type Task,
  type Service,
  pinnedToken,
  windowKeys,
  type SipaDiscovery,
  type SipaKeys,
  registrationPendingError,
  railPendingOf,
  type RailQuery,
  l1PublicClient,
  requireTupleField,
  sipaOriginOf,
  type Page,
  bestEffort,
  depositTokenRoutes,
} from "@obsidion/front-core/headless"
import { addressesPublishing } from "../../deposit/addressesPublishing"
import type { DepositAddress } from "../../sipa/depositTarget"
import type { DepositStage } from "../../deposit/depositStart"

/**
 * How many broadcast addresses the pool keeps ready. Each fill burns one sponsored-broadcast slot
 * of the daily quota.
 */
export const SIPA_POOL_TARGET = 1

const DAY_MS = 24 * 60 * 60_000

/**
 * Oldest a pooled address may be. The relayer drops a broadcast operation still waiting for funds
 * after its max pending age, so an older address would take funds nobody sweeps.
 */
export const SIPA_POOL_MAX_AGE_MS = 14 * DAY_MS

/** A pool fill is a proof: it waits until boot's reads, the old versions' among them, are in. */
const POOL_AFTER: After = {
  firstBalance: true,
  depositsReplayed: true,
  movesReplayed: true,
  historyAtHead: true,
  oldVersionsRead: true,
}

/**
 * The rollup and portal a pooled address was broadcast on. Only that deployment's relayer learns of
 * the address, so a pooled address or fill is served only while its deployment is pinned.
 */
export function sipaPoolDeployment(tuple: OxideEnvTuple): string {
  return `${tuple.rollupVersion}:${requireTupleField(tuple, "portal").toLowerCase()}`
}

/** The lowercase tokens a deposit SIPA of the pinned `tuple`'s forwarding table routes. */
export async function sipaPoolRouteTokens(page: SipaPage, tuple: OxideEnvTuple): Promise<string[]> {
  const forwardingTable = requireTupleField(tuple, "forwardingTable")
  const table = await page.chain.sipaDeploymentTable(forwardingTable).read()
  return depositTokenRoutes(table, page.config.l1ChainId, "deposit").map((r) =>
    r.token.toLowerCase(),
  )
}

/**
 * Whether `record` is in `account`'s pool for `tuple`: broadcast ahead of need on its deployment,
 * under its forwarding table, shown to nobody, and derived after `oldestDay`. A landed one also
 * routes every token of `routeTokens`, the table's deposit tokens: the relayer sweeps only what the
 * broadcast named, so an address broadcast before the table gained a token would strand it. An
 * unknown set on either side does not qualify. A fill not landed yet still qualifies: a queued one
 * reads the table when it sends, and the scan republishes one sent with fewer tokens at once when
 * funds arrive in a token it misses.
 */
export function inSipaPool(
  record: SipaDeposit,
  account: string,
  tuple: OxideEnvTuple,
  oldestDay: number,
  routeTokens: readonly string[] | undefined,
): boolean {
  const origin = record.origin
  const table = origin && origin.protocol !== "legacy-eoa" ? origin.forwardingTable : undefined
  const sent = record.broadcast?.tokens
  const covers =
    record.broadcast?.state !== "landed" ||
    (!!routeTokens && !!sent && routeTokens.every((t) => sent.includes(t as Address)))
  return (
    covers &&
    record.broadcast?.kind === "pool" &&
    record.slot?.deployment === sipaPoolDeployment(tuple) &&
    record.slot.day > oldestDay &&
    record.recipientL2Address.toLowerCase() === account.toLowerCase() &&
    (!table || table.toLowerCase() === tuple.forwardingTable?.toLowerCase())
  )
}

/**
 * The next slot of `day` for `user`: past `floor`, what the chain shows broadcast, and past every
 * slot this device recorded, so a slot is never handed out twice.
 */
export function nextSipaSlot(
  records: readonly SipaDeposit[],
  user: string,
  day: number,
  floor: number,
): number {
  const top = selfSipaNonce(0)
  return records.reduce(
    (next, r) =>
      r.slot?.day === day && r.recipientL2Address.toLowerCase() === user.toLowerCase()
        ? Math.max(next, top - r.slot.nonce + 1)
        : next,
    floor,
  )
}

/** `account`'s slots from the self window's days that owe a broadcast not yet landed. */
export function unpublishedSlots(records: readonly SipaDeposit[], account: string, now: number) {
  const oldestDay = now / DAY_MS - RESOLVER_LOOKBACK_DAYS
  return records.filter(
    (r) =>
      r.slot &&
      r.slot.day > oldestDay &&
      r.broadcast &&
      r.broadcast.state !== "landed" &&
      r.recipientL2Address.toLowerCase() === account.toLowerCase(),
  ).length
}

/** How many of today's slots are already broadcast: slot k is used when its salt is among `salts`. */
export function slotFloor(salts: ReadonlySet<string>, selfSipaKey: Fr, day: number): number {
  let used = 0
  while (salts.has(deriveSelfSipaSecret(selfSipaKey, day, selfSipaNonce(used)).toString())) used++
  return used
}

/** What a derivation reads of the page: its config, its chain and its clock. */
export type SipaPage = Pick<Page, "config" | "chain" | "now">

/**
 * Everything the address depends on: the salt hashed from this wallet's self-SIPA key, and the
 * Registry's CREATE2 prediction over the resulting recipient hash. Deterministic in `(day, nonce)`,
 * so the broadcast re-derives it rather than threading state through.
 */
export async function deriveSipa(
  page: SipaPage,
  wallet: ObsidionWallet,
  tuple: OxideEnvTuple,
  keys: SipaKeys,
  day: number,
  nonce: number,
) {
  const { config } = page
  const selfResolver = new SipaSelfResolver(selfSipaResolverKeys(keys.msk))
  const user = keys.recipient
  const sipaFactory = sipaFactoryOf(tuple, OxideSipaIntent.Deposit)
  const {
    sipaAddress: address,
    sipaArgs,
    intent,
    resolution,
  } = await selfResolver.resolveAddress({
    protocol: tuple.sipaRecoveryProtocol ?? "legacy-eoa",
    user,
    recoveryAccount: keys.recoveryAccount,
    day,
    nonce,
    publicClient: l1PublicClient(config),
    generation: tuple,
    rollupVersion: BigInt(requireTupleField(tuple, "rollupVersion")),
  })
  const meta = await pinnedToken(page, tuple)
  const fields: SipaDepositFields = {
    sipaAddress: address,
    phase: "resolved",
    origin: sipaOriginOf(sipaFactory, sipaArgs, {
      recoveryAccount: resolution.recoveryAccount.toString() as Address,
      accountFactory: requireTupleField(tuple, "accountFactory") as Address,
      forwardingTable: requireTupleField(tuple, "forwardingTable") as Address,
    }),
    recipientL2Address: user.toString(),
    messageSecret: resolution.messageSecret.toString(),
    recipientHash: resolution.recipientHash.toString(),
    recoveryAddress: "",
    l1ChainId: config.l1ChainId,
    networkId: wallet.networkId,
    tokenAddress: meta.address,
    amountAtomic: "0",
    tokenSymbol: meta.symbol,
    startTime: page.now(),
  }
  return { address, fields, resolution, user, intent, sipaArgs }
}

export interface SipaAddressesDeps {
  page: SipaPage
  store: SipaDeposits
  wallet: Service<ObsidionWallet>
  keys: Service<SipaKeys>
  discovery: () => Service<SipaDiscovery>
  /** The sets the resolver hands out this account's addresses on. */
  deployments: ResolverDeployments
  /** Whose pooled addresses a hand-out takes. */
  identity: ReadonlyStore<IdentityView>
  /** Why the account cannot ride the sponsored rail yet. */
  railPending: RailQuery
  /** Runs the broadcasts task now: something it owes changed. */
  wakeBroadcasts(): void
  wake(task: Task): Promise<void>
}

/** The account's deposit addresses, and the task that keeps the pool full. */
export function createSipaAddresses(deps: SipaAddressesDeps) {
  const { store } = deps
  /** Derivations run one at a time: each reads the slots the one before it saved. */
  let deriving: Promise<unknown> = Promise.resolve()
  /** The youngest pool a hand-out asked for since the last fill: older entries do not count. */
  let wanted: number | undefined

  /**
   * The records alone would let a fresh device re-derive a slot another device already broadcast
   * today, so the floor is read off the chain, from the salts this wallet's own `SIPA` events carry.
   * A slot shown elsewhere and never broadcast is invisible here, so this device derives and
   * broadcasts the same address. From the next day nothing derives it: the scan's self window finds
   * its funds for {@link RESOLVER_LOOKBACK_DAYS} chain days, and Settings recovery after that.
   */
  const eventSalts = async (wallet: ObsidionWallet, tuple: OxideEnvTuple, keys: SipaKeys) => {
    await deps.discovery().ready()
    const events = await fetchSipaEvents(
      wallet,
      AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2Token")),
      keys.recipient,
    )
    return new Set(events.map((event) => event.sharedSecretSalt.toString()))
  }
  const nextNonce = async (
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    keys: SipaKeys,
    day: number,
  ) => {
    const salts = await eventSalts(wallet, tuple, keys)
    const used = slotFloor(salts, deriveSelfSipaKey(keys.msk), day)
    console.debug(`[sipaAddresses] slot floor ${used} from ${salts.size} events`)
    const records = await loadRecords(store.view)
    return selfSipaNonce(nextSipaSlot(records, keys.recipient.toString(), day, used))
  }

  /**
   * Derives the account's next address and saves it with its slot and its owed broadcast, in one
   * write: from then on it is never handed out again, and its broadcast lands whatever the page does.
   * A new slot is refused while `SELF_SLOTS.lookahead` are unpublished; a `shown` one never is.
   */
  const deriveSlot = (
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    keys: SipaKeys,
    owed: { kind: "deposit"; shownAt: number } | { kind: "pool"; deployment: string },
    shown?: { day: number; nonce: number },
  ): Promise<Address> => {
    const run = deriving.then(async () => {
      const records = await loadRecords(store.view)
      const unpublished = unpublishedSlots(records, keys.recipient.toString(), deps.page.now())
      if (!shown && unpublished >= SELF_SLOTS.lookahead)
        throw new WalletError("deposit.addressesPublishing")
      const day = shown?.day ?? (await chainEpochDay(wallet))
      const nonce = shown?.nonce ?? (await nextNonce(wallet, tuple, keys, day))
      const { address, fields } = await deriveSipa(deps.page, wallet, tuple, keys, day, nonce)
      const slot = { day, nonce, ...(owed.kind === "pool" ? { deployment: owed.deployment } : {}) }
      const owes = owed.kind === "pool" ? { kind: owed.kind } : owed
      await store.applyAll([
        [address, { type: "derived", fields: { ...fields, slot } }],
        [
          address,
          {
            type: "broadcastOwed",
            address,
            owed: { ...owes, source: { type: "slot" } },
            at: deps.page.now(),
          },
        ],
      ])
      deps.wakeBroadcasts()
      return getAddress(address)
    })
    // The next derivation waits for this one to settle; its caller gets the outcome.
    deriving = Promise.allSettled([run])
    return run
  }

  /**
   * Hands out the account's oldest pooled address, landed ones first, else a fill still proving when
   * `filling`: one write takes it out of the pool and makes its broadcast the user's. A failed read
   * of the table's tokens hands out no landed one.
   */
  const handOutPooled = async (
    account: string,
    tuple: OxideEnvTuple,
    maxAgeMs: number,
    filling: boolean,
  ) => {
    const oldestDay = (deps.page.now() - maxAgeMs) / DAY_MS
    const proving = (r: SipaDeposit) => (r.broadcast?.state === "landed" ? 0 : 1)
    const routeTokens = await bestEffort("unknown", sipaPoolRouteTokens(deps.page, tuple))
    const pool = (await loadRecords(store.view))
      .filter(
        (r) => inSipaPool(r, account, tuple, oldestDay, routeTokens) && (filling || !proving(r)),
      )
      .sort((a, b) => proving(a) - proving(b) || a.broadcast!.createdAt - b.broadcast!.createdAt)
    return store.handOut(
      pool.map((r) => r.sipaAddress),
      deps.page.now(),
    )
  }

  /**
   * Keeps SIPA_POOL_TARGET broadcast addresses ready so a Receive or paylink hands one out without
   * proving. A fill only derives and owes: the broadcasts task proves it, after anything the user is
   * waiting on, and the landed broadcast is the pool's.
   */
  const refillPool = async (
    wallet: ObsidionWallet,
    keys: SipaKeys,
    maxAgeMs: number = SIPA_POOL_MAX_AGE_MS,
  ) => {
    const tuple = await deps.page.chain.oxideTuple.read()
    const oldestDay = (deps.page.now() - maxAgeMs) / DAY_MS
    const account = keys.recipient.toString()
    const routeTokens = await sipaPoolRouteTokens(deps.page, tuple)
    const pooled = (await loadRecords(store.view)).filter((r) =>
      inSipaPool(r, account, tuple, oldestDay, routeTokens),
    ).length
    if (pooled >= SIPA_POOL_TARGET) return
    await deriveSlot(wallet, tuple, keys, { kind: "pool", deployment: sipaPoolDeployment(tuple) })
  }

  /**
   * Settles once the address's broadcast landed. Rejects with the registration's wait while no rail
   * can pay for it, and with the attempt's error once one fails.
   */
  const publish = (address: Address, onStage?: (stage: DepositStage) => void) => async () => {
    if (broadcastJob(store.view.get().records, address)?.state === "landed") return
    onStage?.("broadcasting")
    let failures: number | undefined
    const failed = await watchJob(store.view, address, (job): Error | null | undefined => {
      failures ??= job?.failures ?? 0
      if (!job) return new WalletError("deposit.addressUnpublished")
      if (job.state === "landed") return null
      if (job.state !== "queued") return undefined
      if (job.wait === "registration")
        return registrationPendingError(
          railPendingOf(deps.railPending.get()) || { pending: "message" },
        )
      if (job.failures > failures)
        return new WalletError(job.failure?.code ?? "deposit.broadcastFailed")
      return undefined
    })
    if (failed) throw failed
  }

  const pool: Task = task("sipaPool", {
    needs: { wallet: deps.wallet, keys: deps.keys },
    after: POOL_AFTER,
    every: 12_000,
    backoff: { baseMs: 300_000, maxMs: 300_000 },
    async run({ wallet, keys }) {
      const maxAgeMs = wanted
      wanted = undefined
      await refillPool(wallet, keys, maxAgeMs)
    },
  })

  return {
    pool,
    /**
     * A single-use deposit address for this wallet, never one shown before. A fresh derivation
     * waits for the unlocked account's keys, until `signal` aborts, and owes the broadcasts task a
     * proof. `publishingLimit` refuses a fresh derivation with `deposit.addressesPublishing`.
     */
    async depositAddress(
      tag: string,
      opts?: {
        onStage?: (stage: DepositStage) => void
        publishingLimit?: number
        signal?: AbortSignal
      },
    ): Promise<DepositAddress> {
      const tuple = await deps.page.chain.oxideTuple.read()
      const name = tuple.ensDomain ? `${tag}.${tuple.ensDomain}` : tag
      const account = deps.identity.get().value?.address
      const pooled = account && (await handOutPooled(account, tuple, SIPA_POOL_MAX_AGE_MS, true))
      if (pooled) {
        void deps.wake(pool)
        const address = getAddress(pooled.sipaAddress)
        return pooled.broadcast?.state === "landed"
          ? { address, name, source: "pool" }
          : { address, name, publish: publish(address, opts?.onStage), source: "filling" }
      }
      if (
        opts?.publishingLimit !== undefined &&
        addressesPublishing(broadcastJobs(store.view.get().records)) >= opts.publishingLimit
      )
        throw new WalletError("deposit.addressesPublishing")
      const [wallet, keys] = await Promise.all([
        deps.wallet.ready(opts?.signal),
        deps.keys.ready(opts?.signal),
      ])
      opts?.onStage?.("resolving")
      // The address is fully determined by the derivation — the proof and broadcast only tell the
      // relayer it exists — so it is handed back now and its broadcast lands behind it.
      const address = await deriveSlot(wallet, tuple, keys, {
        kind: "deposit",
        shownAt: deps.page.now(),
      })
      return { address, name, publish: publish(address, opts?.onStage), source: "derived" }
    },
    /**
     * Records `sipa` with its owed broadcast when it is one of this account's own addresses, with its
     * slot, or one the resolver handed out on any of its sets, searched offline from the deployment's
     * first day: Settings recovery's search. False when neither.
     */
    async recordShown(sipa: Address): Promise<boolean> {
      const [wallet, keys] = await Promise.all([deps.wallet.ready(), deps.keys.ready()])
      const tuple = await deps.page.chain.oxideTuple.read()
      const implementation = await readDepositSIPAImplementation(
        l1PublicClient(deps.page.config),
        tuple,
      )
      const deployment = selfDeployment(tuple, implementation, keys.recoveryAccount, [])
      if (!deployment) return false
      const [records, salts] = await Promise.all([
        loadRecords(store.view),
        eventSalts(wallet, tuple, keys),
      ])
      const firstDay = epochDay(Math.floor(Date.parse(tuple.deployedAt) / 1000))
      const today = await chainEpochDay(wallet)
      const found = await findOwnSlot(
        windowKeys(keys),
        deployment,
        sipa,
        records,
        salts,
        firstDay,
        today,
      )
      if (found) {
        await deriveSlot(wallet, tuple, keys, { kind: "deposit", shownAt: deps.page.now() }, found)
        return true
      }
      const paid = await findSlot(
        RESOLVER_SLOTS,
        windowKeys(keys),
        await deps.deployments(keys).read(),
        sipa,
        records,
        salts,
        firstDay,
        today,
      )
      if (!paid) return false
      const at = deps.page.now()
      const context = {
        recipient: keys.recipient,
        l1ChainId: deps.page.config.l1ChainId,
        networkId: wallet.networkId,
        now: at,
      }
      const address = paid.sipaAddress
      await store.applyAll([
        [address, { type: "discovered", fields: resolverCandidateFields(paid, context) }],
        [
          address,
          {
            type: "broadcastOwed",
            address,
            owed: { kind: "deposit", shownAt: at, source: { type: "slot" } },
            at,
          },
        ],
      ])
      deps.wakeBroadcasts()
      return true
    },
    /**
     * Records `sipa` with its owed broadcast when the resolver handed it out on one of its sets: one
     * band of Settings recovery's search, over every day since the deployment's first and the daily
     * nonces from `from`. It starts past the per-day bound, whose nonces `recordShown` reads. Returns
     * where the next band starts while `sipa` is unfound and nonces remain, else undefined.
     */
    async searchResolverShown(sipa: Address, from: number): Promise<number | undefined> {
      const [wallet, keys] = await Promise.all([deps.wallet.ready(), deps.keys.ready()])
      const tuple = await deps.page.chain.oxideTuple.read()
      const firstDay = epochDay(Math.floor(Date.parse(tuple.deployedAt) / 1000))
      const today = await chainEpochDay(wallet)
      const spans = (await deps.deployments(keys).read()).map((deployment) =>
        resolverSearchSpan(windowKeys(keys), deployment, sipa, firstDay, today),
      )
      const found = await searchResolverNonces(spans, Math.max(from, RESOLVER_SLOTS.perDay))
      if (!found || "next" in found) return found?.next
      const at = deps.page.now()
      const context = {
        recipient: keys.recipient,
        l1ChainId: deps.page.config.l1ChainId,
        networkId: wallet.networkId,
        now: at,
      }
      const address = found.record.sipaAddress
      await store.applyAll([
        [address, { type: "discovered", fields: resolverCandidateFields(found.record, context) }],
        [
          address,
          {
            type: "broadcastOwed",
            address,
            owed: { kind: "deposit", shownAt: at, source: { type: "slot" } },
            at,
          },
        ],
      ])
      deps.wakeBroadcasts()
      return undefined
    },
    /**
     * A pooled address published within `maxAgeMs`, handed out as `depositAddress` hands out a
     * pooled one, else null. Never derives, so never asks for the passkey.
     */
    async readyAddress(maxAgeMs: number): Promise<{ address: Address; day: number } | null> {
      const account = deps.identity.get().value?.address
      if (!account) return null
      const tuple = await deps.page.chain.oxideTuple.read()
      const pooled = await handOutPooled(account, tuple, maxAgeMs, false)
      wanted = Math.min(wanted ?? maxAgeMs, maxAgeMs)
      void deps.wake(pool)
      return pooled?.slot ? { address: getAddress(pooled.sipaAddress), day: pooled.slot.day } : null
    },
  }
}

export type SipaAddresses = ReturnType<typeof createSipaAddresses>
