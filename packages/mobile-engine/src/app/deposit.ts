// The deposit screens' reads: the coins the deployment takes at a deposit address, one coin's
// limits, over front-core's deposit facts, capacity and slot grid, and the address the account
// holds. Nothing here signs.
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  activeCapacityKey,
  broadcastJob,
  depositArrivalMinutes,
  depositArrivalSeconds,
  depositTokenValuation,
  derived,
  DEPLOYMENT_TABLE_TTL_MS,
  liveStore,
  loadDepositDisplayFacts,
  loadDepositTokens,
  maximumSendAtomic,
  maximumSendForCapacity,
  memoryStore,
  settlementOf,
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
} from "@obsidion/front-core"
import { parseUnits } from "viem"
import type { HeldAddress, HeldAddressState } from "./sipa"
import type {
  AddressBroadcast,
  DepositAction,
  DepositAddress,
  DepositCoin,
  DepositLimits,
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
  now: () => number
}

/** What the deposit screens read, off the booted wallet's chain. */
export interface DepositReads {
  /** The coins the pinned table takes for a deposit. A failure retries while followed. */
  coins: QueryEntry<DepositTokens>
  /** The limits of `token`, with the network's capacity for it read now. */
  limits(token: string, signal?: AbortSignal): Promise<DepositLimits>
}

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

/**
 * One deposit of `coin`, as the web's address sheet words it. The limit now is the most one transfer
 * may send: the published limit and the portal's cap, and the capacity left when it is known. A
 * swapped coin's credit is set by the swap, so only the published limit bounds it.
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
  const limitNow =
    known?.zero === true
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
    ...(grid && {
      arrivalMinutes: depositArrivalMinutes(
        depositArrivalSeconds({ nowSeconds: input.nowSeconds, ...grid }),
      ),
    }),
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
  return {
    coins,
    async limits(token, signal) {
      const tokens = await coins.read(signal)
      const coin = tokens.offered.find((t) => same(t.address, token))
      if (!coin) throw new WalletError("invariant", `the deployment takes no deposit of ${token}`)
      const store = deps.capacity.store(await activeCapacityKey(deps, coin.settlesIn))
      const [quote, state, grid] = await Promise.all([
        loadDepositDisplayFacts(deps, coin),
        // A fresh read, as the web's Check again starts. It never rejects.
        store.retry(),
        // The arrival time is left out when the grid can't be read.
        bestEffort("unknown", deps.slotGrid.read(signal)),
      ])
      return depositLimits({
        coin,
        tokens,
        quote,
        eligibility: targetEligibility({ store, state }, { status: "unknown" }),
        grid,
        nowSeconds: Math.floor(deps.now() / 1000),
      })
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

const addressOf = (
  held: ShownAddress,
  records: RecordSet<SipaDeposit> | undefined,
): DepositAddress => {
  const broadcast = addressBroadcastOf(records, held.address)
  return {
    address: held.address,
    name: held.name,
    source: held.source ?? "derived",
    ...(broadcast && { broadcast }),
    phase: "ready",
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

  const state = derived(
    [held, coins, limits, failure, holding, records],
    (reading, read, shown, failed, handOut, saved): EngineDeposit | undefined => {
      // A held address shows from sign-in: a relaunch gives the screen it back.
      if (!reading && !handOut?.address) return undefined
      // A failed read of the coins is the failure until a read lands.
      const why = failed ?? handOut?.failure ?? (read?.status === "failed" ? read.error : undefined)
      return {
        ...(read?.status === "ready" && { coins: read.value.offered.map(coinOf) }),
        ...(shown && { limits: shown }),
        ...(handOut?.handingOut && { handingOut: true }),
        ...(handOut?.capped && { capped: true }),
        ...(handOut?.address && { address: addressOf(handOut.address, saved) }),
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
        default:
          throw new WalletError("invariant", `the page serves no deposit ${action.action} yet`)
      }
    },
  }
}
