// The withdraw flow on the page: the routes the network offers, and front-core's Coordinator,
// moved by the app's events.
import { acrossEscrowFactory, acrossExit, type Features } from "@obsidion/config-client"
import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  ACTIVE_SOURCE,
  createClock,
  derived,
  directQuote,
  isFlowCancelled,
  liveStore,
  memoryStore,
  openWithdrawFlow,
  selectWithdrawQuote,
  shownOffer,
  shownQuote,
  sponsorshipRefusal,
  swapsTo,
  withdrawAsks,
  withdrawInitial,
  WITHDRAWAL_ASSETS,
  type AddressScreener,
  type BalanceView,
  type BridgeOutChain,
  type ExecutorTerms,
  type FasterWithdrawalState,
  type QueryEntry,
  type QueryState,
  type ReadonlyStore,
  type ScreeningVerdict,
  type Service,
  type Store,
  type SwapKey,
  type SwapQuote,
  type WithdrawalQuoteState,
  type WithdrawalRecord,
  type WithdrawAsks,
  type WithdrawBalance,
  type WithdrawContext,
  type WithdrawFlow,
  type WithdrawInputs,
  type WithdrawPlan,
  type WithdrawQuotes,
  type WithdrawStage,
  type WithdrawState,
} from "@obsidion/front-core"
import { acrossBridgeRoute } from "@obsidion/sdk"
import type { Address } from "viem"
import type {
  EngineFailure,
  EngineRequests,
  EngineWithdraw,
  ScreenVerdict,
  WithdrawEntry,
  WithdrawFlowEvent,
  WithdrawFlowState,
  WithdrawNotice,
} from "../protocol"
import { addressOf, screenVerdict, type Recipients } from "./recipients"
import { sponsored } from "./withdrawFee"
import type { WithdrawSpeed } from "./withdrawSpeed"

/** The Oxide deployment fields a fresh-address quote or burn reads. */
const FRESH_FIELDS = [
  "swapEscrowFactoryV2",
  "operationExecutor",
  "accountFactory",
  "l2Broadcaster",
  "plainWithdrawalExecutor",
] as const satisfies readonly (keyof OxideEnvTuple)[]

/**
 * A burn's failure in the code its words key on: why the fee's sponsor refused it, as the web
 * wallet's withdraw sheet words it. A withdrawal spends the account's own allowance. Anything else
 * stays as it was.
 */
const burnFailure = (error: unknown): unknown => {
  const refusal = sponsorshipRefusal(error, true)
  if (!refusal) return error
  const detail = error instanceof Error ? error.message : String(error)
  return new WalletError(refusal, detail, { cause: error })
}

/** What the network offers a withdrawal of the account's token. */
export interface WithdrawFacts {
  l1ChainId: number
  /** The network runs a swap stack, and the deployment names every contract in `FRESH_FIELDS`. */
  fresh: boolean
  /** The Across chains a burn of the token can land on, each with the tokens it delivers. */
  routes: BridgeOutChain[]
  /** The page pays a burn's fee on this network, as the burn's own refusal reads. */
  sponsored: boolean
  /** The most one burn may carry through the token's portal. */
  txAmountCap: bigint
}

/**
 * The web wallet's rules (`freshAddressAvailability.ts`, and `bridgeOutChains` in
 * `features/withdraw/bridgeOutQuote.ts`): a fresh address needs a swap stack, which testnet lacks,
 * and a bridge needs the features document's Across chains, an escrow factory for the token's
 * bridge, and a route oxide delivers.
 */
export function withdrawFacts(input: {
  network: Network
  l1ChainId: number
  features: Features
  deployment: OxideDeployment
  tuple: OxideEnvTuple
  txAmountCap: bigint
}): WithdrawFacts {
  const { network, features, tuple } = input
  const swapStack = network === Network.MAINNET || network === Network.SANDBOX
  const across = features.across
  const bridged = !!across && !!acrossEscrowFactory(acrossExit(across, input.deployment), tuple)
  const routes = bridged
    ? across.chains
        .map((chain) => ({
          provider: "across" as const,
          l2Token: tuple.l2Token,
          chain: { chainId: chain.chainId, name: chain.name, etaMinutes: chain.etaMinutes },
          tokens: (chain.out ?? [])
            .filter((token) => acrossBridgeRoute(token.symbol, chain.chainId))
            .map((token) => ({ symbol: token.symbol, address: token.address as Address })),
        }))
        .filter((route) => route.tokens.length > 0)
    : []
  return {
    l1ChainId: input.l1ChainId,
    fresh: swapStack && FRESH_FIELDS.every((field) => !!tuple[field]?.trim()),
    routes,
    sponsored: sponsored(network),
    txAmountCap: input.txAmountCap,
  }
}

/** What a flow prices its burn with on Ethereum. */
export interface WithdrawQuoteReads {
  /** The fee and beneficiary of the executor the burn pays, which the direct route prices. */
  executor: QueryEntry<ExecutorTerms>
  /** A swap route's simulation, read again every 30 s while a flow shows it. */
  swap: (key: SwapKey) => QueryEntry<SwapQuote>
}

/** What `withdraw` replies once the node has the burn. */
export type WithdrawSent = EngineRequests["withdraw"]["result"]

/** What a flow quotes and burns through: the signed-in account's. */
export interface WithdrawAccount {
  quotes: WithdrawQuoteReads
  /** How long a withdrawal takes on this phone: the flow shows its ETA and keeps each burn's time. */
  speed: WithdrawSpeed
  /** The app's passkey sheet is up for a signature. */
  prompting: ReadonlyStore<boolean>
  /**
   * Burns `plan` as one of the account's transactions. `onSent` hears the record once the node
   * has the burn; the burn resolves once it is in a block, or left to the chain.
   */
  burn(
    plan: WithdrawPlan,
    screener: AddressScreener,
    onStage: (stage: WithdrawStage) => void,
    onSent: (sent: WithdrawSent) => void,
  ): Promise<WithdrawalRecord>
}

/** A quote the page reads none of yet: each read refuses. */
function unread<T>(name: string): QueryEntry<T> {
  const error = new WalletError("invariant", `the page reads no ${name} yet`)
  return {
    name,
    get: () => ({ status: "failed", error }),
    subscribe: () => () => {},
    read: () => Promise.reject(error),
    refresh: () => {},
  }
}

const noBridgeQuote = unread<never>("bridge-out quote")

/** Main's balance as the flow checks an amount against it: only a read from this launch counts. */
const balanceView = (main: { atomic: bigint } | undefined): BalanceView => ({
  main: main ?? null,
  readThisSession: !!main,
  known: !!main,
  syncing: false,
  progress: null,
  readAt: undefined,
  token: null,
  anchor: undefined,
})

/**
 * What the flow prices against. The page reads no address facts. The speed quote's offer opens the
 * flow on Faster, as the web wallet's does.
 */
const contextOf = (
  facts: WithdrawFacts,
  cleared: boolean,
  speed: FasterWithdrawalState,
): WithdrawContext => ({
  l1ChainId: facts.l1ChainId,
  l1Name: "Ethereum",
  routes: facts.routes,
  ethCoins: facts.fresh ? WITHDRAWAL_ASSETS.map((asset) => asset.id) : ["DAI"],
  gasOffered: facts.fresh,
  contract: false,
  hasEth: false,
  fresh: false,
  cleared,
  ...(speed.offer && { offer: speed.offer }),
  ...(speed.eta && { eta: speed.eta }),
  speedLoading: speed.loading,
})

/** An ask's quote key on the active deployment: no amount prices the route alone. */
const keyOf = (ask: WithdrawAsks["swapAsk"], recipient: Address | undefined): SwapKey => ({
  source: ACTIVE_SOURCE,
  output: ask.receiveAsset,
  amountAtomic: ask.amountAtomic && ask.amountAtomic > 0n ? ask.amountAtomic : undefined,
  recipient,
  proverTip: ask.proverTip,
  daiForGas: ask.daiForGas,
})

/** A quote key, and the simulation it reads on a swap route the network swaps on. */
interface Priced {
  key: SwapKey
  simulation?: ReadonlyStore<QueryState<SwapQuote>>
}

/** The flow's burn, from its `withdraw`. */
interface Burning {
  /** The passkey sheet has been up for it. */
  prompted: boolean
  sent?: WithdrawSent
  error?: unknown
}

interface OpenFlow {
  flowId: string
  /** The revision last shown, and the flow it showed as JSON. */
  revision: number
  shown?: string
  flow: WithdrawFlow
  facts: WithdrawFacts
  account: WithdrawAccount
  recipients: Recipients
  failure: Store<EngineFailure | undefined>
  burning: Store<Burning | undefined>
  /** Answers the `withdraw` in flight. */
  reply?: (sent: WithdrawSent) => void
  started: AbortController
}

export interface WithdrawFlowsDeps {
  facts: Service<WithdrawFacts>
  /** Main's balance, once this launch reads it. */
  balance: ReadonlyStore<{ atomic: bigint } | undefined>
  /** How a failed burn shows. */
  failure: (error: unknown) => EngineFailure
  /** The signed-in account's checks on a recipient. */
  recipients: () => Recipients
  /** The page's wall time, ms epoch: it times each burn and ages each speed quote. */
  now: () => number
}

/** The account's one withdraw flow at a time, and the slice of state it shows. */
export function openWithdrawFlows(deps: WithdrawFlowsDeps) {
  const current = memoryStore<OpenFlow | undefined>(undefined)

  /** The verdict on the chosen recipient, on the chain the withdrawal lands on, as the web wallet's. */
  const verdictOf = (held: OpenFlow, s: WithdrawState): QueryEntry<ScreeningVerdict> | undefined =>
    s.chosen &&
    held.recipients.verdict(
      s.chosen.recipient,
      s.route.chainId === held.facts.l1ChainId ? undefined : s.route.chainId,
    )

  /** A verdict as the flow shows it: none yet is `screening`. */
  const screeningShown = (
    state: QueryState<ScreeningVerdict> | undefined,
  ): ScreenVerdict | { status: "screening" } =>
    state?.status === "ready"
      ? screenVerdict(state.value)
      : state?.status === "failed"
      ? { status: "error", failure: deps.failure(state.error) }
      : { status: "screening" }

  /** Follows the verdict on each recipient and route the flow picks, which screens it. */
  const screening = (held: OpenFlow) =>
    liveStore<QueryState<ScreeningVerdict> | undefined>(undefined, {
      whileSubscribed(set) {
        let followed: QueryEntry<ScreeningVerdict> | undefined
        let off = () => {}
        const follow = () => {
          const entry = verdictOf(held, held.flow.state.get())
          if (entry === followed) return
          off()
          followed = entry
          off = entry?.subscribe(() => set(entry.get())) ?? (() => {})
          set(entry?.get())
        }
        const stop = held.flow.state.subscribe(follow)
        follow()
        return () => {
          stop()
          off()
        }
      },
    })

  /** The page's second, which ages a speed quote as the web wallet's flow does. */
  const seconds = createClock(1_000, deps.now)

  /** The flow reads its speed quote once past the address, as the web wallet's does. */
  const quotesSpeed = (s: WithdrawState) => {
    const step = s.history.at(-1)
    return step !== undefined && step !== "address" && step !== "etherfi"
  }

  const speedOf = (held: OpenFlow, s: WithdrawState): FasterWithdrawalState =>
    quotesSpeed(s)
      ? shownOffer(held.account.speed.quote.get(), seconds.get())
      : { current: false, loading: false }

  const balanceOf = (held: OpenFlow): WithdrawBalance => ({
    wallet: balanceView(deps.balance.get()),
    txAmountCap: held.facts.txAmountCap,
  })

  /**
   * The burn's quotes on Ethereum, with the gas share and without it, keyed and read as the web
   * wallet's `useSwapSimulation`: the flow hears the first one's answers, which its review checks.
   */
  const pricing = (
    held: OpenFlow,
    s: WithdrawState,
    ctx: WithdrawContext,
    balance: WithdrawBalance,
  ) => {
    const asks = withdrawAsks(s, ctx, balance)
    const priced = (
      ask: WithdrawAsks["swapAsk"],
      simulation: (key: SwapKey) => ReadonlyStore<QueryState<SwapQuote>>,
    ): Priced => {
      const key = keyOf(ask, s.chosen?.recipient)
      return { key, ...(swapsTo(key) && held.facts.fresh && { simulation: simulation(key) }) }
    }
    return {
      swap: priced(asks.swapAsk, held.flow.swapQuote),
      gasless: priced(asks.gaslessAsk, held.account.quotes.swap),
    }
  }

  /** A key's quote: the executor's terms on the direct route, its simulation's on a swap. */
  const quoteOf = (held: OpenFlow, { key, simulation }: Priced): WithdrawalQuoteState => {
    if (!swapsTo(key))
      return directQuote(held.account.quotes.executor.get(), key.proverTip ?? 0n, key.amountAtomic)
    if (!simulation) return { status: "unavailable" }
    return shownQuote(key, { key, state: simulation.get() })
  }

  /**
   * Keeps the flow's quotes read while its state is followed, each simulation and the speed quote
   * polling meanwhile.
   */
  const quoting = (held: OpenFlow) =>
    liveStore<number>(0, {
      whileSubscribed(set) {
        let reads: ReadonlyStore<unknown>[] = []
        let offs: (() => void)[] = []
        let changes = 0
        const changed = () => set(++changes)
        const follow = () => {
          const s = held.flow.state.get()
          const ctx = contextOf(held.facts, false, speedOf(held, s))
          const { swap, gasless } = pricing(held, s, ctx, balanceOf(held))
          const wanted = [
            held.account.quotes.executor,
            swap.simulation,
            gasless.simulation,
            ...(quotesSpeed(s) ? [held.account.speed.quote, seconds] : []),
          ].filter((read) => read !== undefined)
          if (wanted.length === reads.length && wanted.every((read, i) => read === reads[i])) return
          offs.forEach((off) => off())
          reads = wanted
          offs = wanted.map((read) => read.subscribe(changed))
          changed()
        }
        const stops = [held.flow.state.subscribe(follow), deps.balance.subscribe(follow)]
        follow()
        return () => {
          stops.forEach((stop) => stop())
          offs.forEach((off) => off())
        }
      },
    })

  const inputsOf = (held: OpenFlow, s: WithdrawState): WithdrawInputs => {
    const cleared = screeningShown(verdictOf(held, s)?.get()).status === "compliant"
    const ctx = contextOf(held.facts, cleared, speedOf(held, s))
    const balance = balanceOf(held)
    const { swap, gasless } = pricing(held, s, ctx, balance)
    const quotes: WithdrawQuotes = {
      ...ctx,
      swap: quoteOf(held, swap),
      gasless: quoteOf(held, gasless),
      bridge: { status: "idle" },
    }
    const onL1 = s.route.chainId === held.facts.l1ChainId
    return {
      view: selectWithdrawQuote(s, quotes, balance),
      quotes,
      balance,
      screener: held.recipients.screener,
      network: onL1
        ? quotes.l1Name
        : held.facts.routes.find((route) => route.chain.chainId === s.route.chainId)?.chain.name ??
          quotes.l1Name,
      etherfiCash: false,
      saved: [],
      outcome: { start() {}, updateStage() {}, finish() {}, cancel() {} },
      handOff: { current: null },
      openPicker: () => {},
      pickerShown: () => false,
      onClose: () => {},
    }
  }

  /** What `withdraw` can't send yet: any burn where nothing pays its fee, and any swap. */
  const unsendableOf = (held: OpenFlow, view: WithdrawInputs["view"]) =>
    !held.facts.sponsored
      ? ("fees" as const)
      : view.onL1 && !view.direct
      ? ("swap" as const)
      : undefined

  /** The review can be confirmed, and `withdraw` can send its route. */
  const confirmable = (held: OpenFlow, view: WithdrawInputs["view"]) =>
    view.valid && !unsendableOf(held, view)

  /** Why the figures fall short, as the web wallet's amount step says. */
  const noticeOf = (
    s: WithdrawState,
    { view, quotes }: WithdrawInputs,
  ): WithdrawNotice | undefined => {
    if (view.onL1 && s.route.coin !== view.coin) return "no-swaps"
    const gasless = view.gaslessLive ? quotes.gasless : quotes.swap
    if (view.onL1 && (quotes.swap.status === "unavailable" || gasless.status === "unavailable"))
      return "quote-failed"
    if (view.belowFee && s.amount.side === "from" && view.step !== "amount") return "fee-moved"
    return undefined
  }

  const stateOf = (held: OpenFlow): WithdrawFlowState => {
    const s = held.flow.state.get()
    const inputs = inputsOf(held, s)
    const { view } = inputs
    const { offer, eta } = inputs.quotes
    const notice = noticeOf(s, inputs)
    const unsendable = unsendableOf(held, view)
    const feeAtomic = view.feeAtomic ?? view.staleFeeAtomic
    const failure = held.failure.get()
    const burning = held.burning.get()
    const beat =
      s.stage &&
      burning &&
      (burning.sent?.txHash
        ? "sent"
        : held.account.prompting.get()
        ? "signing"
        : burning.prompted
        ? "proving"
        : "preparing")
    const flow: Omit<WithdrawFlowState, "flowId" | "revision"> = {
      step: view.step ?? "address",
      history: [...s.history],
      ...(s.chosen && {
        recipient: {
          address: s.chosen.recipient,
          ...(s.chosen.name && { name: s.chosen.name }),
          screening: screeningShown(verdictOf(held, s)?.get()),
        },
      }),
      amount: s.amount,
      route: s.route,
      gasAtomic: s.gasAtomic.toString(),
      ...(s.speed && { speed: s.speed }),
      ...(failure && { failure }),
      ...(beat && { beat }),
      ...(burning?.sent && { localId: burning.sent.localId }),
      view: {
        chainId: view.chainId,
        coin: view.coin,
        coins: [...view.offered(view.chainId)],
        toDecimals: view.toDecimals,
        gasStep: view.gasStep,
        defaultGasAtomic: view.defaultGasAtomic.toString(),
        ...(view.fundsAtomic !== undefined && { fundsAtomic: view.fundsAtomic.toString() }),
        ...(view.burnAtomic !== undefined && { burnAtomic: view.burnAtomic.toString() }),
        ...(view.canMax &&
          view.maxAtomic !== undefined && { maxAtomic: view.maxAtomic.toString() }),
        canMax: view.canMax,
        ...(view.problem && { limit: view.problem }),
        overspent: view.overspent,
        ...(feeAtomic !== undefined && { feeAtomic: feeAtomic.toString() }),
        pricing: view.pricing,
        ...(view.receivedAtomic !== undefined && {
          receivedAtomic: view.receivedAtomic.toString(),
        }),
        ...(view.etaMinutes !== undefined && { etaMinutes: view.etaMinutes }),
        ...(quotesSpeed(s) && {
          speed: {
            loading: inputs.quotes.speedLoading,
            ...(eta && { standardEtaSeconds: eta.standardSeconds }),
            ...(offer && {
              offer: {
                tipAtomic: offer.proverTip.toString(),
                tippedEtaSeconds: offer.tippedEtaSeconds,
              },
            }),
            settled: view.settled,
            chosen: view.fast ? ("faster" as const) : ("standard" as const),
          },
        }),
        ...(notice && { notice }),
        feeChanged: s.review.changed,
        ...(unsendable && { unsendable }),
        valid: confirmable(held, view),
      },
    }
    const shown = JSON.stringify(flow)
    if (shown !== held.shown) {
      held.revision += 1
      held.shown = shown
    }
    return { flowId: held.flowId, revision: held.revision, ...flow }
  }

  const flowState = liveStore<WithdrawFlowState | undefined>(undefined, {
    whileSubscribed(set) {
      let follows = () => {}
      const follow = () => {
        follows()
        const held = current.get()
        if (!held) {
          follows = () => {}
          return set(undefined)
        }
        const publish = () => set(stateOf(held))
        const stores = [
          held.flow.state,
          held.failure,
          held.burning,
          held.account.prompting,
          deps.balance,
          screening(held),
          quoting(held),
        ]
        const offs = stores.map((store) => store.subscribe(publish))
        follows = () => offs.forEach((off) => off())
        publish()
      }
      const stop = current.subscribe(follow)
      follow()
      return () => {
        stop()
        follows()
      }
    },
  })

  const held = (flowId: string): OpenFlow => {
    const open = current.get()
    if (open?.flowId !== flowId)
      throw new WalletError("invariant", `no withdraw flow ${flowId} is open`)
    return open
  }

  const drop = (open: OpenFlow) => {
    open.flow.close()
    open.started.abort()
  }

  const apply = (flow: WithdrawFlow, event: WithdrawFlowEvent) => {
    switch (event.type) {
      case "go":
        return flow.go(event.step)
      case "back":
        return flow.back()
      case "choose": {
        const chosen = {
          recipient: addressOf(event.recipient),
          ...(event.name && { name: event.name }),
        }
        return flow.choose(chosen, event.then)
      }
      case "typed":
        return flow.typed(event.text, event.side)
      case "max":
        return flow.max()
      case "route":
        return flow.route(event.chainId, event.coin)
      case "gas":
        return flow.gas(BigInt(event.atomic))
      case "speed":
        return flow.speed(event.speed)
      case "review":
        return flow.enterReview()
      case "retry":
        return flow.retry()
    }
  }

  return {
    state: derived([deps.facts, flowState], (facts, flow): EngineWithdraw | undefined =>
      facts.status === "ready"
        ? {
            methods: {
              fresh: facts.value.fresh,
              bridge: facts.value.routes.map(({ chain }) => ({
                chainId: chain.chainId,
                name: chain.name,
              })),
            },
            ...(flow && { flow }),
          }
        : undefined,
    ),

    async open(entry: WithdrawEntry, account: WithdrawAccount): Promise<{ flowId: string }> {
      const facts = await deps.facts.ready()
      const recipients = deps.recipients()
      const failure = memoryStore<EngineFailure | undefined>(undefined)
      const burning = memoryStore<Burning | undefined>(undefined)
      let open: OpenFlow | undefined
      const flow = openWithdrawFlow(
        {
          initial: withdrawInitial(
            {
              ...(entry.recipient && { recipient: addressOf(entry.recipient) }),
              ...(entry.name && { name: entry.name }),
              ...(entry.startChainId !== undefined && { startChainId: entry.startChainId }),
              ...(entry.atAmount && { atAmount: true }),
            },
            facts.l1ChainId,
          ),
          async send(plan, screener, onStage) {
            try {
              const record = await account.burn(plan, screener, onStage, (sent) =>
                open!.reply?.(sent),
              )
              open!.reply?.({
                localId: record.localId,
                ...(record.l2TxHash && { txHash: record.l2TxHash }),
              })
              return record
            } catch (thrown) {
              const error = burnFailure(thrown)
              burning.update((was) => was && { ...was, error })
              throw error
            }
          },
          auth: { beginSigning: () => new AbortController(), endSigning: () => {} },
          recordBurn: (ms) => account.speed.record(ms),
          bridgeOutQuote: () => noBridgeQuote,
          swapQuote: (key) => account.quotes.swap(key),
          stopwatch: () => {
            let lap = deps.now()
            return () => {
              const at = deps.now()
              const ms = at - lap
              lap = at
              return ms
            }
          },
          analytics: { confirmed() {}, submitted() {}, failed() {} },
          reportError: (error) => failure.set(deps.failure(error)),
        },
        () => inputsOf(open!, open!.flow.state.get()),
      )
      open = {
        flowId: crypto.randomUUID(),
        revision: 0,
        flow,
        facts,
        account,
        recipients,
        failure,
        burning,
        started: new AbortController(),
      }
      flow.start(open.started.signal)
      const previous = current.get()
      current.set(open)
      if (previous) drop(previous)
      return { flowId: open.flowId }
    },

    event(flowId: string, event: WithdrawFlowEvent): WithdrawFlowState {
      const open = held(flowId)
      apply(open.flow, event)
      return stateOf(open)
    },

    /** Burns the review's plan, replying once the node has the burn. */
    withdraw(flowId: string): Promise<WithdrawSent> {
      const open = held(flowId)
      const s = open.flow.state.get()
      if (s.stage) throw new WalletError("invariant", "the flow's burn is already running")
      if (s.history.at(-1) !== "review" || !confirmable(open, inputsOf(open, s).view))
        throw new WalletError("invariant", "the flow's review can't be confirmed")
      const { burning, account } = open
      burning.set({ prompted: false })
      const off = account.prompting.subscribe(() => {
        if (account.prompting.get()) burning.update((was) => was && { ...was, prompted: true })
      })
      return new Promise((resolve, reject) => {
        open.reply = (sent) => {
          open.reply = undefined
          burning.update((was) => was && { ...was, sent })
          resolve(sent)
        }
        const ended = () => {
          off()
          if (!open.reply) return
          open.reply = undefined
          const { error } = burning.get() ?? {}
          // A cancel or a closed passkey sheet sent nothing.
          reject(
            error !== undefined && !isFlowCancelled(error)
              ? error
              : new WalletError("aborted", "the withdrawal was cancelled"),
          )
        }
        void open.flow.submit().then(ended, (error: unknown) => {
          burning.update((was) => was && { ...was, error })
          ended()
        })
      })
    },

    close(flowId: string): null {
      const open = current.get()
      if (open?.flowId !== flowId) return null
      current.set(undefined)
      drop(open)
      return null
    },
  }
}

export type WithdrawFlows = ReturnType<typeof openWithdrawFlows>
