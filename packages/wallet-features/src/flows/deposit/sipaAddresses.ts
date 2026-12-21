/**
 * The account's own deposit addresses: the one writer of `derived` and `shown`. Each view hands out
 * an address nobody was shown, so senders paying this wallet cannot be linked to each other by a
 * shared address: a pooled one broadcast in the background, else a pool fill still proving, else a
 * fresh derivation. A verified view shows the last one handed out again until funds reach it.
 * `SipaSelfResolver` derives the address from a key only this wallet holds, and the address, its
 * slot and its owed broadcast save in one write before it is handed out; the broadcasts task then
 * proves the broadcast that tells the relayer it exists.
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
  isUnfundedSipaDeposit,
  findSlot,
  loadRecords,
  newestSweep,
  RESOLVER_LOOKBACK_DAYS,
  RESOLVER_SLOTS,
  resolverCandidateFields,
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
  verifiedReadiness,
  verifiedTakesUntil,
  type BridgeInRecord,
  type Page,
  type RecordSet,
  type UnresolvedSend,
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
export const POOL_AFTER: After = {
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

/** A deposit pool: the main rail's addresses, or the verified rail's. */
export type SipaPoolRail = "main" | "verified"

/**
 * Whether `record` is in `account`'s pool of `rail` for `tuple`: made ready ahead of need on its
 * deployment, under its forwarding table, shown to nobody, and derived after `oldestDay`. Both
 * rails share the deployment and the table, so a verified address is the verified rail's alone.
 */
export function inSipaPool(
  record: SipaDeposit,
  account: string,
  tuple: OxideEnvTuple,
  oldestDay: number,
  rail: SipaPoolRail = "main",
): boolean {
  const origin = record.origin
  const table = origin && origin.protocol !== "legacy-eoa" ? origin.forwardingTable : undefined
  const unshown = record.verified
    ? rail === "verified" && record.verified.shownAt === undefined
    : rail === "main" && record.broadcast?.kind === "pool"
  return (
    unshown &&
    record.slot?.deployment === sipaPoolDeployment(tuple) &&
    record.slot.day > oldestDay &&
    record.recipientL2Address.toLowerCase() === account.toLowerCase() &&
    (!table || table.toLowerCase() === tuple.forwardingTable?.toLowerCase())
  )
}

/**
 * Whether `record` is one of `account`'s verified addresses under `set`: the verified factory
 * derived it. Both rails share the table, so its factory is what names the set.
 */
export function onVerifiedSet(record: SipaDeposit, account: string, set: OxideEnvTuple): boolean {
  const factory = record.origin?.sipaFactory
  return (
    !!record.verified &&
    record.recipientL2Address.toLowerCase() === account.toLowerCase() &&
    (!factory || factory.toLowerCase() === set.depositSIPAFactory?.toLowerCase())
  )
}

/** The verified address last handed out to `account` under `set`. */
export function newestVerifiedShown(
  records: readonly SipaDeposit[],
  account: string,
  set: OxideEnvTuple,
): SipaDeposit | undefined {
  return records.reduce<SipaDeposit | undefined>((newest, r) => {
    const at = onVerifiedSet(r, account, set) ? r.verified?.shownAt : undefined
    return at !== undefined && at > (newest?.verified?.shownAt ?? -1) ? r : newest
  }, undefined)
}

const poolAge = (r: SipaDeposit) => r.broadcast?.createdAt ?? r.startTime

/**
 * The addresses this device sent funds to, lowercase, which no scan may show yet: a saved hold's,
 * and the recipient of each bridge-in but one dropped before its call.
 */
export function selectPaidAddresses(
  holds: Pick<RecordSet<UnresolvedSend>, "records">,
  bridgeIns: { records: readonly BridgeInRecord[] },
): ReadonlySet<string> {
  const paid = new Set(holds.records.map((hold) => hold.address.toLowerCase()))
  for (const r of bridgeIns.records)
    if (r.originTxHash || r.status !== "failed") paid.add(r.recipient.toLowerCase())
  return paid
}

/** Whether funds reached `record`'s address: a scan saw them, or this device's send confirmed. */
const funded = (record: SipaDeposit) =>
  !isUnfundedSipaDeposit(record) ||
  newestSweep(record) !== undefined ||
  !!record.fundingTxHash ||
  !!record.funding

/** Whether `record` is funded, or this device sent some to it (`paid`). */
const paidTo = (record: SipaDeposit, paid: ReadonlySet<string>) =>
  funded(record) || paid.has(record.sipaAddress.toLowerCase())

/**
 * The verified address the rail offers `account` under `set` at `now`, ms: the last one handed out
 * while it takes deposits and nothing was paid to it, so a second view shows it again, else the
 * oldest pooled one that is ready. Once paid, from here (`paid`) or as a scan sees, the next view
 * gets another, so L1 does not see one address funded twice.
 */
export function verifiedOffer(
  records: readonly SipaDeposit[],
  account: string,
  set: OxideEnvTuple,
  now: number,
  paid: ReadonlySet<string>,
): SipaDeposit | undefined {
  const shown = newestVerifiedShown(records, account, set)
  if (shown && !paidTo(shown, paid) && verifiedTakesUntil(shown, now) !== undefined) return shown
  const ready = (r: SipaDeposit) => verifiedReadiness(r, now).status === "ready"
  const oldestDay = (now - SIPA_POOL_MAX_AGE_MS) / DAY_MS
  return records
    .filter((r) => inSipaPool(r, account, set, oldestDay, "verified") && ready(r))
    .sort((a, b) => poolAge(a) - poolAge(b))[0]
}

/**
 * Just after the newest verified hand-out that is `funded`, ms; undefined while none is.
 * `fillVerified` counts the pool from here on, so a funded address gives up its place and one
 * handed out later keeps it. A send this device only began is not funding: one the user then
 * turns down must start no authorization.
 */
export function verifiedFundedSince(records: readonly SipaDeposit[]): number | undefined {
  const at = records.reduce<number | undefined>((newest, r) => {
    const shownAt = r.verified?.shownAt
    return shownAt !== undefined && shownAt > (newest ?? -1) && funded(r) ? shownAt : newest
  }, undefined)
  return at === undefined ? undefined : at + 1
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

/**
 * `account`'s slots from the self window's days whose broadcast has not landed: a plain one owed, or
 * a verified one with none landed yet.
 */
export function unpublishedSlots(records: readonly SipaDeposit[], account: string, now: number) {
  const oldestDay = now / DAY_MS - RESOLVER_LOOKBACK_DAYS
  const unpublished = (r: SipaDeposit) =>
    r.verified
      ? !r.verified.authorizations.some((a) => a.log?.landed || a.outbox?.landed)
      : !!r.broadcast && r.broadcast.state !== "landed"
  return records.filter(
    (r) =>
      r.slot &&
      r.slot.day > oldestDay &&
      unpublished(r) &&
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
  /** The verified rail, where the session runs one. */
  verified?: VerifiedPool
}

/** A main-rail hand-out's options. */
export interface MainRailOptions {
  rail?: "main"
  onStage?: (stage: DepositStage) => void
  publishingLimit?: number
  signal?: AbortSignal
}

/** What the pool reads of the verified rail. */
export interface VerifiedPool {
  /** Its SIPA set; undefined while no bridge of the deployment takes verified deposits. */
  set(): Promise<OxideEnvTuple | undefined>
  /** The addresses this device sent funds to (`selectPaidAddresses`). */
  paid(): ReadonlySet<string>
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
  const eventSalts = async (wallet: ObsidionWallet, keys: SipaKeys) => {
    await deps.discovery().ready()
    // Both rails take their salts from the same slots and announce on the one token.
    const tuple = await deps.page.chain.oxideTuple.read()
    const events = await fetchSipaEvents(
      wallet,
      AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2Token")),
      keys.recipient,
    )
    return new Set(events.map((event) => event.sharedSecretSalt.toString()))
  }
  const nextNonce = async (wallet: ObsidionWallet, keys: SipaKeys, day: number) => {
    const salts = await eventSalts(wallet, keys)
    const used = slotFloor(salts, deriveSelfSipaKey(keys.msk), day)
    console.debug(`[sipaAddresses] slot floor ${used} from ${salts.size} events`)
    const records = await loadRecords(store.view)
    return selfSipaNonce(nextSipaSlot(records, keys.recipient.toString(), day, used))
  }

  /**
   * Derives the account's next address and saves it with its slot and its owed broadcast, in one
   * write: from then on it is never handed out again, and its broadcast lands whatever the page does.
   * A verified address owes none: the verified Tasks authorize and broadcast it. A new slot is
   * refused while `SELF_SLOTS.lookahead` are unpublished; a `shown` one never is.
   */
  const deriveSlot = (
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    keys: SipaKeys,
    owed:
      | { kind: "deposit"; shownAt: number }
      | { kind: "pool"; deployment: string }
      | { kind: "verified"; deployment: string },
    shown?: { day: number; nonce: number },
  ): Promise<Address> => {
    const run = deriving.then(async () => {
      const records = await loadRecords(store.view)
      const unpublished = unpublishedSlots(records, keys.recipient.toString(), deps.page.now())
      if (!shown && unpublished >= SELF_SLOTS.lookahead)
        throw new WalletError("deposit.addressesPublishing")
      const day = shown?.day ?? (await chainEpochDay(wallet))
      const nonce = shown?.nonce ?? (await nextNonce(wallet, keys, day))
      const { address, fields } = await deriveSipa(deps.page, wallet, tuple, keys, day, nonce)
      const slot = {
        day,
        nonce,
        ...(owed.kind === "deposit" ? {} : { deployment: owed.deployment }),
      }
      if (owed.kind === "verified") {
        await store.apply(address, {
          type: "derived",
          fields: { ...fields, slot, verified: { authorizations: [] } },
        })
        return getAddress(address)
      }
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
   * `filling`: one write takes it out of the pool and makes its broadcast the user's.
   */
  const handOutPooled = async (
    account: string,
    tuple: OxideEnvTuple,
    maxAgeMs: number,
    filling: boolean,
  ) => {
    const oldestDay = (deps.page.now() - maxAgeMs) / DAY_MS
    const proving = (r: SipaDeposit) => (r.broadcast?.state === "landed" ? 0 : 1)
    const pool = (await loadRecords(store.view))
      .filter((r) => inSipaPool(r, account, tuple, oldestDay) && (filling || !proving(r)))
      .sort((a, b) => proving(a) - proving(b) || poolAge(a) - poolAge(b))
    return store.handOut(
      pool.map((r) => r.sipaAddress),
      deps.page.now(),
    )
  }

  /**
   * Keeps SIPA_POOL_TARGET broadcast addresses ready so a Receive or paylink hands one out without
   * proving. A fill only derives and owes: the broadcasts task proves it after anything the user is
   * waiting on.
   */
  const refillPool = async (
    wallet: ObsidionWallet,
    keys: SipaKeys,
    maxAgeMs: number = SIPA_POOL_MAX_AGE_MS,
  ) => {
    const oldestDay = (deps.page.now() - maxAgeMs) / DAY_MS
    const tuple = await deps.page.chain.oxideTuple.read()
    const pooled = (await loadRecords(store.view)).filter((r) =>
      inSipaPool(r, keys.recipient.toString(), tuple, oldestDay),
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

  /**
   * A single-use deposit address for this wallet. On the main rail it is never one shown before: a
   * fresh derivation waits for the unlocked account's keys, until `signal` aborts, and owes the
   * broadcasts task a proof; `publishingLimit` refuses one with `deposit.addressesPublishing`. On
   * the verified rail it is the address `verifiedOffer` names, which shows again until it is paid,
   * else null: nothing derives, proves or wakes there, so no step of another address follows a
   * hand-out.
   */
  function depositAddress(tag: string, opts: { rail: "verified" }): Promise<DepositAddress | null>
  function depositAddress(tag: string, opts?: MainRailOptions): Promise<DepositAddress>
  async function depositAddress(
    tag: string,
    opts?: MainRailOptions | { rail: "verified" },
  ): Promise<DepositAddress | null> {
    const tuple = await deps.page.chain.oxideTuple.read()
    const name = tuple.ensDomain ? `${tag}.${tuple.ensDomain}` : tag
    const account = deps.identity.get().value?.address
    if (opts?.rail === "verified") {
      const set = await deps.verified?.set()
      const now = deps.page.now()
      const records = await loadRecords(store.view)
      const offer =
        account && set && verifiedOffer(records, account, set, now, deps.verified!.paid())
      if (!offer) return null
      // One shown before is shown again and writes nothing.
      if (offer.verified?.shownAt === undefined && !(await store.handOut([offer.sipaAddress], now)))
        return null
      return { address: getAddress(offer.sipaAddress), name, source: "pool" }
    }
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
  }

  return {
    pool,
    depositAddress,
    /**
     * Derives a verified address while the verified pool, as it stood at `since`, ms, holds fewer
     * than SIPA_POOL_TARGET: one handed out after `since` still holds its place, so no derivation
     * follows a hand-out. `verifiedFill` fills, and authorizes what it derives, in one run.
     */
    async fillVerified(wallet: ObsidionWallet, keys: SipaKeys, since: number): Promise<void> {
      const set = await deps.verified?.set()
      if (!set) return
      const oldestDay = (deps.page.now() - SIPA_POOL_MAX_AGE_MS) / DAY_MS
      const account = keys.recipient.toString()
      const deployment = sipaPoolDeployment(set)
      const held = (await loadRecords(store.view)).filter(
        (r) =>
          inSipaPool(r, account, set, oldestDay, "verified") ||
          (r.slot?.deployment === deployment &&
            r.recipientL2Address.toLowerCase() === account.toLowerCase() &&
            (r.verified?.shownAt ?? -Infinity) >= since),
      ).length
      if (held >= SIPA_POOL_TARGET) return
      await deriveSlot(wallet, set, keys, { kind: "verified", deployment })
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
        eventSalts(wallet, keys),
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

/** The main rail's hand-out, which the deposit screens take. */
export interface MainRailAddresses {
  depositAddress(tag: string, opts?: MainRailOptions): Promise<DepositAddress>
}

/** The verified rail's hand-out, which the deposit screen takes beside the main rail's. */
export interface VerifiedRailAddresses {
  depositAddress(tag: string, opts: { rail: "verified" }): Promise<DepositAddress | null>
}
