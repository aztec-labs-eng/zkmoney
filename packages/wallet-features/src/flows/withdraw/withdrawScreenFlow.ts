import { getAddress } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import {
  ETHERFI_CONTACT_NAME,
  memoryStore,
  upsertSavedL1WalletContact,
  type AddressScreener,
  type PasskeyPolicy,
  type QueryEntry,
  type QueryState,
  type ReadonlyStore,
  type WalletPlatform,
  type WithdrawalRecord,
  recordBurnDuration,
  type SwapQuote,
  ACTIVE_SOURCE,
  type SwapKey,
  amountBucket,
  routeFee,
  type ExecutorTerms,
  ETHERFI_PROVIDER,
  lapTimer,
} from "@obsidion/front-core/headless"
import { actionFailed } from "../../failureCode"
import type { BridgeOutToken } from "@obsidion/sdk"
import { failureCodeOf } from "../../operations/operations"
import type { ProvingOutcome } from "../../operations/provingOutcome"
import { submitBridgeOut } from "./bridgeOut"
import {
  answerFloor,
  bridgeOutDecimals,
  bridgeOutSendable,
  type BridgeOutAnswer,
  type BridgeOutAsk,
  type BridgeOutReads,
} from "./bridgeOutQuote"
import { saveEtherfiAddress } from "./etherfiContact"
import { submitFreshAddressWithdrawal } from "./freshAddressGateway"
import {
  submitSponsoredWithdrawal,
  type WithdrawSession,
  type WithdrawStage,
} from "./withdrawGateway"
import {
  CENT,
  bridgeFee,
  bridgeKey,
  feeRoute,
  selectWithdrawQuote,
  type Chosen,
  type WithdrawBalance,
  type WithdrawPlan,
  type WithdrawQuoteView,
  type WithdrawQuotes,
  type WithdrawStep,
} from "./withdrawQuoteView"
import type { WithdrawalSpeed } from "../../withdraw/withdrawalSpeed"
import {
  DEFAULT_WITHDRAWAL_RECEIVE_ASSET,
  type WithdrawalReceiveAsset,
} from "../../withdraw/withdrawAssets"
import { connectedRecipient } from "./walletRecipient"
import type { WithdrawStart } from "./withdrawStart"
import type { WithdrawFlowEntry } from "../../withdrawEntry"
import { withdrawTransition, type WithdrawEvent, type WithdrawState } from "./withdrawTransition"
import type { SavedL1Wallet } from "@obsidion/front-core/headless"
import type { L1Wallet } from "@obsidion/front-core/headless"

export type SentRecord = Pick<WithdrawalRecord, "localId" | "phase" | "rawAmount" | "tokenDecimals">

export interface WithdrawFlowDeps {
  initial: WithdrawState
  signing?: ReadonlyStore<boolean>
  send(
    plan: WithdrawPlan,
    screener: AddressScreener,
    onStage: (stage: WithdrawStage) => void,
  ): Promise<SentRecord>
  auth: { beginSigning(): AbortController; endSigning(window: AbortController): void }
  passkey: Pick<PasskeyPolicy, "isCancelled">
  platform: Pick<WalletPlatform, "telemetry" | "errors">
  now: () => number
  saveRecipient?: (plan: WithdrawPlan, etherfi: boolean) => Promise<unknown>
  saveEtherfi?: (address: `0x${string}`, previous?: `0x${string}`) => Promise<unknown>
  recordBurn(ms: number): Promise<unknown>
  l1Wallet: Pick<L1Wallet, "connectAnother" | "view">
  bridgeOutQuote: (ask: BridgeOutAsk) => QueryEntry<BridgeOutAnswer>
  swapQuote: (key: SwapKey) => QueryEntry<SwapQuote>
  executorTerms: QueryEntry<ExecutorTerms>
}

export type WithdrawScreenSession = WithdrawSession & {
  auth: WithdrawFlowDeps["auth"]
  page: { chain: BridgeOutReads } & Pick<
    WithdrawFlowDeps,
    "l1Wallet" | "bridgeOutQuote" | "swapQuote"
  > & { activeExecutorTerms: WithdrawFlowDeps["executorTerms"] }
}

export interface SendHandOff {
  beat: "preparing" | "signing" | "proving"
  leave(): void
}

export interface WithdrawInputs {
  view: WithdrawQuoteView
  quotes: WithdrawQuotes
  balance: WithdrawBalance
  screener: AddressScreener
  network: string
  etherfiCash: boolean
  saved: readonly SavedL1Wallet[]
  outcome: ProvingOutcome
  handOff: { current: SendHandOff | null }
  onClose: () => void
  toWallet: () => void
}

export function withdrawInitial(
  entry: WithdrawFlowEntry,
  l1ChainId: number,
  start?: WithdrawStart,
): WithdrawState {
  const atAmount = !!entry.atAmount && !!entry.recipient
  const first: WithdrawStep = entry.start ?? "address"
  return {
    history: start?.history ?? (atAmount ? [first, "amount"] : [first]),
    chosen:
      start?.chosen ?? (atAmount ? { recipient: entry.recipient!, name: entry.name } : undefined),
    route: {
      chainId: start?.chainId ?? entry.startChainId ?? l1ChainId,
      coin: start?.coin ?? DEFAULT_WITHDRAWAL_RECEIVE_ASSET,
    },
    amount: { text: start?.amount ?? "", side: start?.side ?? "from", maxed: !!start?.maxed },
    gasAtomic: start?.gasAtomic ?? 5n * 10n ** BigInt(DEFAULT_DECIMALS),
    speed: start?.speed,
    review: { feeAtomic: undefined, changed: !!start?.feeChanged },
    sent: start?.sent,
    stage: start?.stage,
    signing: false,
    live: false,
    closed: false,
    donation: start?.donation,
  }
}

export function sendPlan(session: WithdrawScreenSession) {
  return (
    plan: WithdrawPlan,
    screener: AddressScreener,
    onStage: (stage: WithdrawStage) => void,
  ): Promise<WithdrawalRecord> => {
    const deps = { screener, session }
    const { route } = plan
    const recipient = {
      recipient: plan.recipient,
      recipientAlias: plan.name,
      recipientProvenance: plan.provenance,
    }
    if (route.kind === "bridge")
      return submitBridgeOut(
        deps,
        { ...route.choice, ...recipient, amountAtomic: plan.burnAtomic, proverTip: plan.proverTip },
        onStage,
      )
    if (plan.fresh)
      return submitFreshAddressWithdrawal(
        deps,
        {
          ...recipient,
          amountAtomic: plan.amountAtomic,
          burnAtomic: plan.burnAtomic,
          gasAtomic: plan.gasAtomic,
          fundsAsset: plan.coin,
          quote: route.quote,
        },
        onStage,
      )
    return submitSponsoredWithdrawal(
      deps,
      plan.recipient,
      plan.burnAtomic,
      onStage,
      plan.name,
      plan.coin,
      route.kind === "swap" ? route.quote : undefined,
      plan.proverTip,
      plan.provenance,
    )
  }
}

export function withdrawFlowDeps(
  session: WithdrawScreenSession,
  initial: WithdrawState,
  signing?: ReadonlyStore<boolean>,
): WithdrawFlowDeps {
  const { contacts, page } = session
  return {
    initial,
    signing,
    send: sendPlan(session),
    auth: session.auth,
    passkey: page.platform.passkey,
    platform: page.platform,
    now: page.now,
    saveRecipient: contacts
      ? (plan, etherfi) =>
          upsertSavedL1WalletContact(contacts, {
            address: plan.recipient,
            name: etherfi ? plan.name ?? ETHERFI_CONTACT_NAME : plan.name,
            provider: etherfi ? ETHERFI_PROVIDER : undefined,
          })
      : undefined,
    saveEtherfi: contacts
      ? (address, previous) => saveEtherfiAddress(contacts, address, previous)
      : undefined,
    recordBurn: (ms) => recordBurnDuration(session.burnDurations, ms),
    l1Wallet: page.l1Wallet,
    bridgeOutQuote: page.bridgeOutQuote,
    swapQuote: page.swapQuote,
    executorTerms: page.activeExecutorTerms,
  }
}

const abs = (n: bigint) => (n < 0n ? -n : n)
const same = (a?: string | null, b?: string | null) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase()

export function openWithdrawFlow(deps: WithdrawFlowDeps, latest: () => WithdrawInputs) {
  const state = memoryStore<WithdrawState>(deps.initial)
  const s = () => state.get()
  const dispatch = (event: WithdrawEvent) => state.set(withdrawTransition(s(), event))
  let shown: AbortSignal | undefined
  let solving: AbortController | undefined
  let ceremony: AbortController | undefined
  let cancel: AbortController | undefined
  let following: (() => void) | undefined

  const resolveIfMoved = (fee: bigint) => {
    const { amount, solve } = s()
    if (solving || amount.side !== "to" || !solve) return
    if (solve.fee === undefined || abs(fee - solve.fee) > CENT)
      void bestEffort("unknown", solveTo())
  }

  const price = async (
    view: WithdrawQuoteView,
    from: bigint,
    signal: AbortSignal,
  ): Promise<{ received: bigint; fee: bigint } | undefined> => {
    const { onL1, route, coin, chainId, pricedTip, toDecimals } = view
    if (!onL1) {
      if (!route) return undefined
      const ask = {
        provider: route.provider,
        l2Token: route.l2Token,
        chainId,
        token: coin as BridgeOutToken,
        amount: from,
        proverTip: pricedTip,
      }
      const answer = await deps.bridgeOutQuote(ask).read(signal)
      if (!answer.quote) return undefined
      return { received: answer.quote.minReceived, fee: bridgeFee(from, answer.quote, toDecimals) }
    }
    if (view.direct) {
      const { floorAtomic: fee } = routeFee(pricedTip, await deps.executorTerms.read(signal))
      return { received: from - fee, fee }
    }
    const quote = await deps
      .swapQuote({
        source: ACTIVE_SOURCE,
        output: coin,
        amountAtomic: from,
        recipient: s().chosen?.recipient,
        proverTip: pricedTip,
        daiForGas: 0n,
      })
      .read(signal)
    return quote.estimate && { received: quote.estimate.amountOut, fee: quote.fee.floorAtomic }
  }

  async function solveTo() {
    solving?.abort()
    const run = (solving = new AbortController())
    try {
      await solveGuesses(run.signal)
    } finally {
      if (solving === run) solving = undefined
    }
  }

  async function solveGuesses(signal: AbortSignal) {
    const { quotes, balance } = latest()
    const view = selectWithdrawQuote(s(), quotes, balance)
    const to = view.typedAtomic
    if (s().amount.side !== "to" || !to) return
    let from = view.guessFrom(to)
    dispatch({ type: "priced", solve: { from, tries: 0, fee: view.feeAtomic } })
    for (let tries = 0; tries < 2; tries++) {
      let priced: Awaited<ReturnType<typeof price>>
      try {
        priced = await price(view, from, signal)
      } catch (e) {
        if (signal.aborted) return
        throw e
      }
      if (signal.aborted || !priced || (!view.direct && priced.received === 0n)) return
      const miss = to - priced.received
      const missDai =
        view.coin === "ETH"
          ? (miss * (from - priced.fee)) / priced.received
          : miss * 10n ** BigInt(DEFAULT_DECIMALS - view.toDecimals)
      if (abs(missDai) <= CENT) {
        dispatch({ type: "priced", solve: { from, tries, fee: priced.fee } })
        return
      }
      from = from + missDai > 0n ? from + missDai : 1n
      dispatch({ type: "priced", solve: { from, tries: tries + 1, fee: priced.fee } })
    }
  }
  const solve = () => void bestEffort("unknown", solveTo())

  const bridgePriced = (ask: BridgeOutAsk, answer: BridgeOutAnswer) => {
    const { view } = latest()
    const decimals = bridgeOutDecimals(ask.token, ask.chainId)
    const own = answer.quote && ask.amount === view.fundsAtomic
    const fee = own ? bridgeFee(ask.amount, answer.quote, decimals) : undefined
    dispatch({
      type: "priced",
      bridge: {
        key: bridgeKey(ask),
        route: feeRoute(ask.chainId, ask.token, ask.proverTip),
        floor: answerFloor(answer),
        answer,
        fee,
      },
      fee,
    })
    if (fee !== undefined) resolveIfMoved(fee)
  }
  const reviewed = new WeakMap<
    QueryEntry<BridgeOutAnswer>,
    ReadonlyStore<QueryState<BridgeOutAnswer>>
  >()

  const sendable = async (
    plan: WithdrawPlan,
    view: WithdrawQuoteView,
    signal: AbortSignal,
  ): Promise<WithdrawPlan | undefined> => {
    const { route } = plan
    if (route.kind !== "bridge" || !view.route) return plan
    const { choice } = route
    const ask: BridgeOutAsk = {
      provider: view.route.provider,
      l2Token: view.route.l2Token,
      chainId: choice.chain.chainId,
      token: choice.token,
      amount: plan.burnAtomic,
      proverTip: plan.proverTip,
    }
    const entry = deps.bridgeOutQuote(ask)
    entry.refresh()
    const fresh = await entry.read(signal)
    const quote = bridgeOutSendable(choice.quote, fresh)
    if (quote) return { ...plan, route: { kind: "bridge", choice: { ...choice, quote } } }
    dispatch({ type: "cancelled" })
    bridgePriced(ask, fresh)
    return undefined
  }

  const observed = new WeakMap<QueryEntry<SwapQuote>, ReadonlyStore<QueryState<SwapQuote>>>()
  const swapPriced = (key: SwapKey, fee: bigint) => {
    const route = feeRoute(latest().quotes.l1ChainId, key.output, key.proverTip ?? 0n)
    dispatch({
      type: "priced",
      fee,
      ...((key.daiForGas ?? 0n) === 0n && { lastFee: { route, fee } }),
    })
    resolveIfMoved(fee)
  }

  const land = (account: string, walletName: string | null) => {
    if (s().history.at(-1) !== "amount") return
    dispatch({ type: "choose", chosen: connectedRecipient(account, latest().saved, walletName) })
  }

  return {
    state: state.readonly,
    start(started: AbortSignal) {
      shown = started
      started.addEventListener("abort", () => {
        solving?.abort()
        following?.()
      })
      const prompt = deps.signing
      if (prompt) {
        const follow = () => !s().live && dispatch({ type: "signing", signing: prompt.get() })
        follow()
        const off = prompt.subscribe(follow)
        started.addEventListener("abort", off)
      }
      if (s().amount.side === "to") solve()
    },

    bridgeQuote(ask: BridgeOutAsk): QueryEntry<BridgeOutAnswer> {
      const entry = deps.bridgeOutQuote(ask)
      return {
        ...entry,
        read: async (readSignal) => {
          const answer = await entry.read(readSignal)
          bridgePriced(ask, answer)
          return answer
        },
      }
    },

    bridgeReview(ask: BridgeOutAsk): ReadonlyStore<QueryState<BridgeOutAnswer>> {
      const entry = deps.bridgeOutQuote(ask)
      const known = reviewed.get(entry)
      if (known) return known
      const store: ReadonlyStore<QueryState<BridgeOutAnswer>> = {
        get: () => entry.get(),
        // eslint-disable-next-line local/listener-set -- ZKM-1978
        subscribe(listener) {
          let seen: BridgeOutAnswer | undefined
          const check = () => {
            const state = entry.get()
            if (state.status !== "ready" || state.value === seen) return
            seen = state.value
            bridgePriced(ask, state.value)
          }
          check()
          return entry.subscribe(() => {
            check()
            listener()
          })
        },
      }
      reviewed.set(entry, store)
      return store
    },

    swapQuote(key: SwapKey): ReadonlyStore<QueryState<SwapQuote>> {
      const entry = deps.swapQuote(key)
      const known = observed.get(entry)
      if (known) return known
      const store: ReadonlyStore<QueryState<SwapQuote>> = {
        get: () => entry.get(),
        // eslint-disable-next-line local/listener-set -- ZKM-1978
        subscribe(listener) {
          let seen: SwapQuote | undefined
          const check = () => {
            const state = entry.get()
            if (state.status !== "ready" || state.value === seen) return
            seen = state.value
            swapPriced(key, state.value.fee.floorAtomic)
          }
          check()
          return entry.subscribe(() => {
            check()
            listener()
          })
        },
      }
      observed.set(entry, store)
      return store
    },

    go(step: WithdrawStep) {
      dispatch({
        type: "go",
        step,
        ...(step === "gas" && { gasAtomic: latest().view.defaultGasAtomic }),
      })
    },
    back() {
      dispatch({ type: "back" })
    },
    enterReview() {
      dispatch({ type: "enterReview", feeAtomic: latest().view.reviewFeeAtomic })
    },
    choose(chosen: Chosen, then?: WithdrawStep) {
      dispatch({ type: "choose", chosen, then })
    },
    chooseEtherfi(
      address: `0x${string}`,
      opts: { save: boolean; unsaved: boolean; previous?: `0x${string}` },
    ) {
      if (opts.save && deps.saveEtherfi)
        void bestEffort("unknown", deps.saveEtherfi(address, opts.previous))
      dispatch({
        type: "choose",
        chosen: {
          recipient: address,
          name: ETHERFI_CONTACT_NAME,
          etherfi: true,
          unsaved: opts.unsaved,
        },
        then: "amount",
      })
    },
    typed(text: string, side: "from" | "to") {
      dispatch({ type: "typed", text, side })
      if (side === "to") solve()
    },
    max() {
      dispatch({ type: "max" })
    },
    route(chainId: number, coin: WithdrawalReceiveAsset) {
      dispatch({ type: "route", chainId, coin })
      if (s().amount.side === "to") solve()
    },
    gas(gasAtomic: bigint) {
      dispatch({ type: "gas", gasAtomic })
    },
    speed(speed: WithdrawalSpeed) {
      const moved = latest().view.speed !== speed
      dispatch({ type: "speed", speed })
      if (moved && s().amount.side === "to") solve()
    },
    beat(beat: SendHandOff["beat"]) {
      dispatch({ type: "signing", signing: beat !== "proving" })
      if (beat !== "proving" || !s().stage || s().closed) return
      latest().handOff.current?.leave()
      dispatch({ type: "closed" })
      latest().onClose()
      latest().toWallet()
    },
    solve,

    connectWallet() {
      return deps.l1Wallet.connectAnother(shown)
    },
    walletPicked() {
      following?.()
      const from = s().chosen?.recipient
      const fresh = () => {
        const { account, walletName, connecting, pickerOpen } = deps.l1Wallet.view.get()
        if (account && !same(account, from)) {
          stop()
          land(account, walletName)
        } else if (!connecting && !pickerOpen) stop()
      }
      const off = deps.l1Wallet.view.subscribe(fresh)
      const stop = () => {
        off()
        following = undefined
      }
      following = stop
      fresh()
    },
    pickSaved(wallet: SavedL1Wallet, etherfi: boolean) {
      dispatch({
        type: "choose",
        chosen: { recipient: getAddress(wallet.address), name: wallet.name, etherfi },
      })
    },

    async submit() {
      const { view } = latest()
      const plan = view.plan()
      if (!plan || s().stage) return
      const { screener, network, etherfiCash, outcome } = latest()
      const unsaved = !!s().chosen?.unsaved
      const context = plan.route.kind === "bridge" ? "withdraw:bridge-out" : "withdraw:submit"
      const cancelled = (cancel = new AbortController())
      const signingWindow = (ceremony = deps.auth.beginSigning())
      dispatch({ type: "submitted", plan, chain: network })
      const { telemetry, errors } = deps.platform
      outcome.start("building")
      telemetry.event("withdraw_confirmed", { asset: "main" })
      const elapsed = lapTimer(deps.now)
      const onStage = (stage: WithdrawStage) => {
        if (stage === "proving" && cancelled.signal.aborted) throw cancelled.signal.reason
        outcome.updateStage(stage)
        dispatch({ type: "staged", stage })
      }
      try {
        const burning = await sendable(plan, view, cancelled.signal)
        if (!burning) {
          outcome.cancel()
          return
        }
        const record = await deps.send(burning, screener, onStage)
        outcome.finish()
        const mined = record.phase !== "submitting"
        const durationMs = elapsed()
        if (mined && plan.route.kind !== "bridge")
          void bestEffort("unknown", deps.recordBurn(durationMs))
        telemetry.event("withdraw_submitted", {
          asset: "main",
          duration_ms: mined ? durationMs : undefined,
          amount_bucket: amountBucket(BigInt(record.rawAmount ?? 0), record.tokenDecimals),
        })
        if (plan.route.kind !== "bridge" && !unsaved && deps.saveRecipient)
          void bestEffort("unknown", deps.saveRecipient(plan, etherfiCash))
        dispatch({ type: "staged", stage: undefined, localId: record.localId })
      } catch (e) {
        if (cancelled.signal.aborted || deps.passkey.isCancelled(e)) {
          outcome.cancel()
          if (!s().closed) dispatch({ type: "cancelled" })
          return
        }
        outcome.finish()
        actionFailed(telemetry.event, context, e)
        if (s().closed) return
        errors.report(e, context)
        dispatch({ type: "failed", code: failureCodeOf(e) })
      } finally {
        deps.auth.endSigning(signingWindow)
        ceremony = undefined
        cancel = undefined
        dispatch({ type: "staged", stage: undefined })
      }
    },

    close() {
      const { handOff, outcome, onClose } = latest()
      if (handOff.current?.beat === "signing") ceremony?.abort()
      const { stage } = s()
      if (stage === "building") cancel?.abort()
      else if (stage) {
        handOff.current?.leave()
        outcome.finish()
      }
      dispatch({ type: "closed" })
      onClose()
    },

    retry() {
      dispatch({ type: "back", to: "amount" })
    },
  }
}

export type WithdrawFlow = ReturnType<typeof openWithdrawFlow>
