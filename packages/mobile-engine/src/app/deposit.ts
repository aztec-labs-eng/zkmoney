// The deposit screens' reads: the coins the deployment takes at a deposit address, one coin's
// limits, over front-core's deposit facts, capacity and slot grid, and the address the account
// holds. Nothing here signs.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  activeCapacityKey,
  broadcastJob,
  depositAmounts,
  depositArrivalMinutes,
  depositArrivalSeconds,
  depositTokenValuation,
  derived,
  DEPLOYMENT_TABLE_TTL_MS,
  isNativeEth,
  isUnfundedSipaDeposit,
  liveStore,
  loadDepositDisplayFacts,
  loadDepositTokens,
  maximumSendAtomic,
  maximumSendForCapacity,
  memoryStore,
  selectSipaDeposit,
  settlementOf,
  sipaSweepsReceived,
  targetEligibility,
  type AddressRoute,
  type ArrivalGrid,
  type CapacityEligibility,
  type ChainFacts,
  type DepositDisplayFacts,
  type DepositFacts,
  type DepositToken,
  type DepositTokens,
  type PortalCapacityRegistry,
  type QueryEntry,
  type QueryFactory,
  type QueryState,
  type ReadonlyStore,
  type RecordSet,
  type ShownAddress,
  type SipaDeposit,
  type SipaProcessingObserver,
} from "@obsidion/front-core"
import { parseUnits } from "viem"
import { processingObservers } from "./processing"
import type { AddressWatch, HeldAddress, HeldAddressState } from "./sipa"
import type {
  AddressBroadcast,
  DepositAction,
  DepositAddress,
  DepositCoin,
  DepositLimits,
  DepositWatch,
  EngineAmount,
  EngineDeposit,
  EngineFailure,
} from "../protocol"

/** A failed read of the coins is read again after this, doubling to 5 min, as on the web. */
const COINS_RETRY_MS = 5_000

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

const amount = (atomic: bigint, decimals: number): EngineAmount => ({
  atomic: atomic.toString(),
  decimals,
})

export interface DepositReadDeps extends Pick<DepositFacts, "config" | "client" | "swapChainId"> {
  chain: Pick<ChainFacts, "oxideTuple" | "oxideDeployment" | "deploymentTable" | "tokenMetadata">
  query: QueryFactory
  capacity: PortalCapacityRegistry
  /** The rollup's slot grid, which a deposit's arrival is counted on. */
  slotGrid: QueryEntry<ArrivalGrid>
  /** The configured L1 chain: a deposit recorded on another has no portal here. */
  l1ChainId: number
  now: () => number
}

/** What the deposit screens read, off the booted wallet's chain. */
export interface DepositReads {
  /** The coins the pinned table takes for a deposit. A failure retries while followed. */
  coins: QueryEntry<DepositTokens>
  /** The limits of `token`, with the network's capacity for it read now. */
  limits(token: string, signal?: AbortSignal): Promise<DepositLimits>
  /**
   * What an address holds of `token`, counted in its row's units, comes to: why it isn't credited as
   * it is, what the sweep keeps, and when it arrives, with the coin's limits and the network's
   * capacity read now.
   */
  spotted(token: string, heldRow: bigint, signal?: AbortSignal): Promise<SpottedRead>
  /**
   * Why each of `deposits` waiting for its sweep still waits, read through the capacity stores the limits read.
   * DEP.10.
   */
  processing(deposits: ReadonlyStore<RecordSet<SipaDeposit>>): SipaProcessingObserver
}

/** A read of the funds an address holds. */
export interface SpottedRead {
  problem?: DepositAddress["problem"]
  /** What the sweep keeps, in the row's units. */
  fee: bigint
  /** Absent when the slot grid can't be read. */
  arrivalMinutes?: number
}

/** About how long a deposit spotted at `nowSeconds` takes to reach the balance. */
const arrivalAt = (grid: ArrivalGrid, nowSeconds: number) =>
  depositArrivalMinutes(depositArrivalSeconds({ nowSeconds, ...grid }))

/** What a screen shows of a read of the network's capacity for an address, which names no amount. */
export function capacityOf(eligibility: CapacityEligibility): DepositLimits["capacity"] {
  switch (eligibility.kind) {
    case "checking":
      return "checking"
    case "amount-unknown":
      return eligibility.zero ? "none" : eligibility.low ? "low" : "ok"
    default:
      return "unknown"
  }
}

/** What one deposit of a coin may carry now, in its own units. */
interface DepositBounds {
  /** The published limit and the portal's cap. */
  most?: bigint
  /** What the network's capacity still takes, when it is read and not empty. */
  fits?: bigint
  /** The capacity is read, and empty. */
  empty: boolean
}

/** A swapped coin's credit is set by the swap, so only the published limit bounds it. */
function depositBounds({
  coin,
  tokens,
  quote,
  eligibility,
}: {
  coin: DepositToken
  tokens: DepositTokens
  quote: DepositDisplayFacts
  eligibility: CapacityEligibility
}): DepositBounds {
  const route: AddressRoute = {
    kind: "deposit",
    decimals: coin.decimals,
    swap: coin.swapped,
    feeAtomic: quote.sweepFeeAtomic,
    txAmountCap: quote.txAmountCap,
  }
  const valuation = depositTokenValuation({
    accepted: tokens.offered.map((t) => t.address),
    token: coin.address,
  })
  const most = maximumSendAtomic(route, valuation)
  const known = eligibility.kind === "amount-unknown" ? eligibility : undefined
  const fits =
    known && !known.zero
      ? maximumSendForCapacity(route, known.snapshot.availableAtomic, valuation)
      : undefined
  return {
    ...(most !== undefined && { most }),
    ...(fits !== undefined && { fits }),
    empty: known?.zero === true,
  }
}

/**
 * Why what an address holds of `coin`, counted in its row's units, isn't credited as it is: over
 * what one deposit may carry, or over what the network's capacity takes now. Capacity that can't be
 * read says nothing.
 */
export function spottedProblem(input: {
  coin: DepositToken
  tokens: DepositTokens
  quote: DepositDisplayFacts
  eligibility: CapacityEligibility
  heldRow: bigint
}): DepositAddress["problem"] {
  const { most, fits, empty } = depositBounds(input)
  const row = settlementOf(input.tokens, input.coin)
  // Any stablecoin funds its row one to one, in its own units, as the web's sheet counts it.
  const held = (input.heldRow * 10n ** BigInt(input.coin.decimals)) / 10n ** BigInt(row.decimals)
  if (most !== undefined && held > most) return "limit"
  if (empty || (fits !== undefined && held > fits)) return "capacity"
  return undefined
}

/**
 * One deposit of `coin`, as the web's address sheet words it. The limit now is the most one transfer
 * may send: the published limit and the portal's cap, and the capacity left when it is known.
 */
export function depositLimits(input: {
  coin: DepositToken
  tokens: DepositTokens
  quote: DepositDisplayFacts
  eligibility: CapacityEligibility
  grid?: ArrivalGrid
  nowSeconds: number
}): DepositLimits {
  const { coin, tokens, quote, eligibility, grid } = input
  const { most, fits, empty } = depositBounds(input)
  const limitNow = empty
    ? 0n
    : fits !== undefined && most !== undefined && fits < most
    ? fits
    : most
  return {
    token: coin.address,
    // One whole coin, the web's "$1".
    minimum: amount(parseUnits("1", coin.decimals), coin.decimals),
    ...(limitNow !== undefined && { limitNow: amount(limitNow, coin.decimals) }),
    fee: amount(quote.sweepFeeAtomic, settlementOf(tokens, coin).decimals),
    ...(grid && { arrivalMinutes: arrivalAt(grid, input.nowSeconds) }),
    capacity: capacityOf(eligibility),
  }
}

export function openDepositReads(deps: DepositReadDeps): DepositReads {
  const coins = deps.query<[], DepositTokens>("depositTokens", {
    load: () => loadDepositTokens(deps),
    // A read after the table's reuse window reads it again, so a changed route shows.
    stale: DEPLOYMENT_TABLE_TTL_MS,
    retry: { baseMs: COINS_RETRY_MS, maxMs: 300_000 },
  })()
  /** `token` among `listed`, which the deployment takes. */
  const coinOf = (listed: readonly DepositToken[], token: string) => {
    const coin = listed.find((t) => same(t.address, token))
    if (!coin) throw new WalletError("invariant", `the deployment takes no deposit of ${token}`)
    return coin
  }
  /** A coin's fee and cap, and the network's capacity for it, read now. */
  const assess = async (coin: DepositToken) => {
    const store = deps.capacity.store(await activeCapacityKey(deps, coin.settlesIn))
    const [quote, state] = await Promise.all([
      loadDepositDisplayFacts(deps, coin),
      // A fresh read, as the web's Check again starts. It never rejects.
      store.retry(),
    ])
    return { quote, eligibility: targetEligibility({ store, state }, { status: "unknown" }) }
  }
  return {
    coins,
    processing: processingObservers(deps),
    async limits(token, signal) {
      const tokens = await coins.read(signal)
      const coin = coinOf(tokens.offered, token)
      const [read, grid] = await Promise.all([
        assess(coin),
        // The arrival time is left out when the grid can't be read.
        bestEffort("unknown", deps.slotGrid.read(signal)),
      ])
      return depositLimits({
        coin,
        tokens,
        ...read,
        grid,
        nowSeconds: Math.floor(deps.now() / 1000),
      })
    },
    async spotted(token, heldRow, signal) {
      const tokens = await coins.read(signal)
      const coin = coinOf(tokens.options, token)
      const [read, grid] = await Promise.all([
        assess(coin),
        bestEffort("unknown", deps.slotGrid.read(signal)),
      ])
      const problem = spottedProblem({ coin, tokens, ...read, heldRow })
      return {
        ...(problem && { problem }),
        fee: read.quote.sweepFeeAtomic,
        ...(grid && { arrivalMinutes: arrivalAt(grid, Math.floor(deps.now() / 1000)) }),
      }
    },
  }
}

const coinOf = (t: DepositToken): DepositCoin => ({
  token: t.address,
  symbol: t.symbol,
  decimals: t.decimals,
  settlesIn: t.settlesIn,
  swapped: t.swapped,
})

/**
 * Where an address's broadcast stands, as a screen says it: nothing until the account's records are
 * read, so a launch never shows a landed one as queued. A read record that owes none is queued.
 */
export const addressBroadcastOf = (
  records: RecordSet<SipaDeposit> | undefined,
  address: string,
): AddressBroadcast | undefined => {
  if (!records?.loaded) return undefined
  const job = broadcastJob(records.records, address)
  if (!job) return { state: "queued" }
  const { state, wait } = job
  return {
    state,
    ...(state === "queued" && job.failure && { failed: true }),
    ...((wait === "registration" || wait === "balanceMove") && { wait }),
  }
}

/**
 * The token an address's record counts its funds in, and its decimals: the row's when the address
 * swaps, as Activity counts it. Absent before funds name a token.
 */
const rowOf = (record: SipaDeposit | undefined) => {
  const token = record?.rowToken ?? record?.tokenAddress
  if (!record || !token || isNativeEth(record.tokenAddress)) return undefined
  return {
    token,
    decimals: record.rowToken ? DEFAULT_DECIMALS : record.tokenDecimals ?? DEFAULT_DECIMALS,
  }
}

/** Funds reached the address: a read saw them, or the rail moved them on. */
const fundsReached = (record: SipaDeposit) =>
  BigInt(record.heldBalance ?? 0) > 0n || !isUnfundedSipaDeposit(record)

/** What reached the address: the deposit's gross, else what a read saw there. */
const spottedOf = (record: SipaDeposit): DepositAddress["spotted"] => {
  const row = rowOf(record)
  if (!row) return undefined
  const { grossAtomic } = depositAmounts(record, row.decimals)
  const atomic = grossAtomic > 0n ? grossAtomic : BigInt(record.heldBalance ?? 0)
  return atomic > 0n ? { ...amount(atomic, row.decimals), token: row.token } : undefined
}

/** The last read of the funds an address held. */
interface Assessed extends SpottedRead {
  address: string
  token: string
  /** The balance it read, in the row's units. */
  held: string
}

/** `assessed` read the funds `record` holds of its token now. */
const readOf = (assessed: Assessed | undefined, record: SipaDeposit) =>
  !!assessed &&
  same(assessed.address, record.sipaAddress) &&
  same(assessed.token, record.tokenAddress ?? "") &&
  assessed.held === (record.heldBalance ?? "0")

/** What the balance gains from `record`, once its sweep names the fee. */
const creditOf = (record: SipaDeposit): DepositAddress["arriving"] => {
  const row = rowOf(record)
  if (!row) return undefined
  const { netAtomic, feeKnown } = depositAmounts(record, row.decimals)
  return feeKnown ? { ...amount(netAtomic, row.decimals), token: row.token } : undefined
}

const addressOf = (
  held: ShownAddress,
  records: RecordSet<SipaDeposit> | undefined,
  assessed: Assessed | undefined,
): DepositAddress => {
  const broadcast = addressBroadcastOf(records, held.address)
  const shown = {
    address: held.address,
    name: held.name,
    source: held.source ?? "derived",
    ...(broadcast && { broadcast }),
  }
  const record = records?.loaded ? selectSipaDeposit(records, held.address) : undefined
  if (!record || !fundsReached(record)) return { ...shown, phase: "ready" }
  const spotted = spottedOf(record)
  if (sipaSweepsReceived(record)) {
    const arrived = creditOf(record) ?? spotted
    return { ...shown, phase: "arrived", ...(spotted && { spotted }), ...(arrived && { arrived }) }
  }
  // A read of another address says nothing of this one; one of other funds, nothing of why these wait.
  const read = assessed && same(assessed.address, record.sipaAddress) ? assessed : undefined
  const problem = readOf(read, record) ? read?.problem : undefined
  // A swap's rate is only known once it runs.
  const fee =
    read && same(read.token, record.tokenAddress ?? "") && !record.rowToken ? read.fee : undefined
  const left = spotted && fee !== undefined ? BigInt(spotted.atomic) - fee : undefined
  const arriving =
    creditOf(record) ??
    (spotted && left !== undefined
      ? { ...spotted, atomic: (left > 0n ? left : 0n).toString() }
      : undefined)
  return {
    ...shown,
    phase: "spotted",
    ...(spotted && { spotted }),
    ...(problem && { problem }),
    ...(arriving && { arriving }),
    ...(read?.arrivalMinutes !== undefined && { arrivalMinutes: read.arrivalMinutes }),
  }
}

/**
 * What a watched address holds, in its record's token, else the deployment's: absent while neither
 * is known. A record the rail has not read yet has no time to show.
 */
const watchOf = (
  record: SipaDeposit | undefined,
  tokens: DepositTokens | undefined,
  readAt: number | undefined,
  failed: boolean,
): DepositWatch | undefined => {
  const row =
    rowOf(record) ??
    (tokens && { token: tokens.settlement.address, decimals: tokens.settlement.decimals })
  if (!row) return undefined
  return {
    held: { ...amount(BigInt(record?.heldBalance ?? 0), row.decimals), token: row.token },
    ...(record?.observedFrom && readAt !== undefined && { readAt }),
    ...(failed && { failed: true }),
  }
}

export interface DepositSlice {
  /** Absent until a deposit screen asks for something. */
  state: ReadonlyStore<EngineDeposit | undefined>
  act(action: DepositAction): Promise<null>
}

/**
 * `EngineState.account.deposit`: the coins once a screen asks, then the limits of the coin it last
 * asked for. An action's reply is null, and the slice carries its outcome.
 */
export function openDeposit({
  reads,
  address,
  held: holding,
  records,
  watching,
  processing,
  failureOf,
}: {
  /** The signed-in account's reads. Throws while none is signed in. */
  reads: () => DepositReads
  /** The signed-in account's address. Throws while none is signed in. */
  address: () => HeldAddress
  /** The account's held address, from its sign-in on. */
  held: ReadonlyStore<HeldAddressState | undefined>
  /** The account's deposit records, from its sign-in on. */
  records: ReadonlyStore<RecordSet<SipaDeposit> | undefined>
  /** The signed-in account's reads of its addresses on Ethereum. Throws while none is signed in. */
  watching: () => AddressWatch
  /** Why the signed-in account's deposits wait. Throws while none is signed in. */
  processing: () => SipaProcessingObserver
  /** How the page words a failure on the bridge. */
  failureOf(e: unknown): EngineFailure
}): DepositSlice {
  const held = memoryStore<DepositReads | undefined>(undefined)
  const coins = liveStore<QueryState<DepositTokens> | undefined>(undefined, {
    whileSubscribed(set) {
      let follows = () => {}
      const follow = () => {
        follows()
        const entry = held.get()?.coins
        follows = entry?.subscribe(() => set(entry.get())) ?? (() => {})
        set(entry?.get())
      }
      const stop = held.subscribe(follow)
      follow()
      return () => {
        stop()
        follows()
      }
    },
  })
  const limits = memoryStore<DepositLimits | undefined>(undefined)
  const failure = memoryStore<unknown>(undefined)
  /** Only the last limits asked for land. */
  let asked = 0
  /** Present while a screen watches: when the chain was last read. */
  const watched = memoryStore<{ readAt?: number } | undefined>(undefined)
  /** The last check's read didn't land. */
  const checkFailed = memoryStore(false)
  const assessed = memoryStore<Assessed | undefined>(undefined)
  let unwatch = () => {}

  /** The held address's record, once the records are read. */
  const heldRecord = () => {
    const shown = holding.get()?.address
    const saved = records.get()
    return shown && saved?.loaded ? selectSipaDeposit(saved, shown.address) : undefined
  }
  /** Reads what the held address's funds come to: once for each balance it holds, or anew on a check. */
  const assess = async (deposits: DepositReads, again: boolean) => {
    const record = heldRecord()
    const heldRow = BigInt(record?.heldBalance ?? 0)
    if (!record?.tokenAddress || heldRow === 0n || sipaSweepsReceived(record)) return
    if (!again && readOf(assessed.get(), record)) return
    const read = await deposits.spotted(record.tokenAddress, heldRow)
    assessed.set({
      address: record.sipaAddress,
      token: record.tokenAddress,
      held: heldRow.toString(),
      ...read,
    })
  }

  const state = derived(
    [held, coins, limits, failure, holding, records, watched, checkFailed, assessed],
    (
      reading,
      read,
      shown,
      failed,
      handOut,
      saved,
      looking,
      lastFailed,
      found,
    ): EngineDeposit | undefined => {
      // A held address shows from sign-in: a relaunch gives the screen it back.
      if (!reading && !handOut?.address) return undefined
      // A failed read of the coins is the failure until a read lands.
      const why = failed ?? handOut?.failure ?? (read?.status === "failed" ? read.error : undefined)
      const record =
        handOut?.address && saved?.loaded
          ? selectSipaDeposit(saved, handOut.address.address)
          : undefined
      const watch =
        looking &&
        handOut?.address &&
        watchOf(
          record,
          read?.status === "ready" ? read.value : undefined,
          looking.readAt,
          lastFailed,
        )
      return {
        ...(read?.status === "ready" && { coins: read.value.offered.map(coinOf) }),
        ...(shown && { limits: shown }),
        ...(handOut?.handingOut && { handingOut: true }),
        ...(handOut?.capped && { capped: true }),
        ...(handOut?.address && { address: addressOf(handOut.address, saved, found) }),
        ...(watch && { watch }),
        ...(why !== undefined && { failure: failureOf(why) }),
      }
    },
  )

  const run = async (deposits: DepositReads, work: () => Promise<void>) => {
    held.set(deposits)
    failure.set(undefined)
    try {
      await work()
    } catch (e) {
      failure.set(e)
    }
    return null
  }

  return {
    state,
    async act(action) {
      const deposits = reads()
      // The first action's subscription reads the coins.
      const asking = held.get() !== undefined
      switch (action.action) {
        case "coins":
          return run(deposits, async () => {
            if (asking) deposits.coins.refresh()
            // The entry's failed state is the slice's failure, and the entry retries it.
            await bestEffort("unknown", deposits.coins.read())
          })
        case "limits": {
          const { token } = action
          if (typeof token !== "string")
            throw new WalletError("invariant", "the action names no token")
          const mine = ++asked
          return run(deposits, async () => {
            try {
              const read = await deposits.limits(token)
              if (mine === asked) limits.set(read)
            } catch (e) {
              if (mine === asked) throw e
            }
          })
        }
        case "address":
          return run(deposits, () => address().handOut())
        case "dropAddress":
          return run(deposits, () => address().drop())
        case "watch": {
          const { on } = action
          if (typeof on !== "boolean")
            throw new WalletError("invariant", "the action says neither on nor off")
          return run(deposits, async () => {
            unwatch()
            if (!on) return
            const source = watching()
            const follow = () => {
              const readAt = source.observedAt.get()
              // A read that landed answers a check that didn't.
              if (readAt !== watched.get()?.readAt) checkFailed.set(false)
              watched.set({ ...(readAt !== undefined && { readAt }) })
              void bestEffort("unknown", assess(deposits, false))
            }
            // While subscribed, the account reads its addresses every few seconds.
            const off = source.observedAt.subscribe(follow)
            follow()
            unwatch = () => {
              off()
              watched.set(undefined)
              unwatch = () => {}
            }
          })
        }
        case "check":
          return run(deposits, async () => {
            const source = watching()
            // The read runs only while something watches, so the check holds a watch of its own.
            const off = source.observedAt.subscribe(() => {})
            try {
              const before = source.observedAt.get()
              await source.check()
              checkFailed.set(source.observedAt.get() === before)
            } finally {
              off()
            }
            await bestEffort("unknown", assess(deposits, true))
          })
        case "recheck": {
          const { sipaAddress } = action
          if (typeof sipaAddress !== "string")
            throw new WalletError("invariant", "the action names no deposit address")
          // The activity shows what the read finds; a read that fails is a reason too, so it never rejects.
          await processing().retry(sipaAddress)
          return null
        }
        default:
          throw new WalletError(
            "invariant",
            `the page serves no deposit ${(action as { action: unknown }).action}`,
          )
      }
    },
  }
}
