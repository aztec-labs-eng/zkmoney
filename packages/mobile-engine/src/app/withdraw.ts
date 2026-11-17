// The withdraw flow on the page: the routes the network offers, and front-core's Coordinator,
// moved by the app's events.
import { acrossEscrowFactory, acrossExit, type Features } from "@obsidion/config-client"
import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  derived,
  isFlowCancelled,
  liveStore,
  memoryStore,
  openWithdrawFlow,
  selectWithdrawQuote,
  withdrawInitial,
  WITHDRAWAL_ASSETS,
  type AddressScreener,
  type BalanceView,
  type BridgeOutChain,
  type QueryEntry,
  type QueryState,
  type ReadonlyStore,
  type ScreeningVerdict,
  type Service,
  type Store,
  type WithdrawalRecord,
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
} from "../protocol"
import { addressOf, screenVerdict, type Recipients } from "./recipients"

/** The Oxide deployment fields a fresh-address quote or burn reads. */
const FRESH_FIELDS = [
  "swapEscrowFactoryV2",
  "operationExecutor",
  "accountFactory",
  "l2Broadcaster",
  "plainWithdrawalExecutor",
] as const satisfies readonly (keyof OxideEnvTuple)[]

/** What the network offers a withdrawal of the account's token. */
export interface WithdrawFacts {
  l1ChainId: number
  /** The network runs a swap stack, and the deployment names every contract in `FRESH_FIELDS`. */
  fresh: boolean
  /** The Across chains a burn of the token can land on, each with the tokens it delivers. */
  routes: BridgeOutChain[]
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
    txAmountCap: input.txAmountCap,
  }
}

/** The burn's quotes on Ethereum, with the gas share and without it. */
export type WithdrawQuote = Pick<WithdrawQuotes, "swap" | "gasless">

/** Nothing quoted, so no review can be confirmed: an account's quote until the page reads one. */
export const NO_WITHDRAW_QUOTE: WithdrawQuote = {
  swap: { status: "unavailable" },
  gasless: { status: "unavailable" },
}

/** What `withdraw` replies once the node has the burn. */
export type WithdrawSent = EngineRequests["withdraw"]["result"]

/** What a flow quotes and burns through: the signed-in account's. */
export interface WithdrawAccount {
  quote(state: WithdrawState): WithdrawQuote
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
const noSwapQuote = unread<never>("swap quote")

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

/** The flow's quotes: the account's for the burn. The page reads no address facts or speed offer. */
function quotesOf(facts: WithdrawFacts, quote: WithdrawQuote, cleared: boolean): WithdrawQuotes {
  return {
    l1ChainId: facts.l1ChainId,
    l1Name: "Ethereum",
    routes: facts.routes,
    ethCoins: facts.fresh ? WITHDRAWAL_ASSETS.map((asset) => asset.id) : ["DAI"],
    gasOffered: facts.fresh,
    contract: false,
    hasEth: false,
    fresh: false,
    cleared,
    speedLoading: false,
    ...quote,
    bridge: { status: "idle" },
  }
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

  const inputsOf = (held: OpenFlow, s: WithdrawState): WithdrawInputs => {
    const { account } = held
    const cleared = screeningShown(verdictOf(held, s)?.get()).status === "compliant"
    const quotes = quotesOf(held.facts, account.quote(s), cleared)
    const balance = { wallet: balanceView(deps.balance.get()), txAmountCap: held.facts.txAmountCap }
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

  const stateOf = (held: OpenFlow): WithdrawFlowState => {
    const s = held.flow.state.get()
    const view = inputsOf(held, s).view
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
        valid: view.valid,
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
            } catch (error) {
              burning.update((was) => was && { ...was, error })
              throw error
            }
          },
          auth: { beginSigning: () => new AbortController(), endSigning: () => {} },
          recordBurn: () => Promise.resolve(),
          bridgeOutQuote: () => noBridgeQuote,
          swapQuote: () => noSwapQuote,
          stopwatch: () => () => 0,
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
      if (s.history.at(-1) !== "review" || !inputsOf(open, s).view.valid)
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
