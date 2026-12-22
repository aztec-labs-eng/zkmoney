import {
  decodeFunctionData,
  erc20Abi,
  isAddressEqual,
  parseUnits,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { WalletError, bestEffort } from "@obsidion/core/errors"
import {
  memoryStore,
  type BridgeInPays,
  type BridgeInQuote,
  type BridgeInQuoteRequest,
  type BridgeIns,
  type DepositAdmission,
  type PortalCapacityStore,
  type QueryEntry,
  type ReadonlyStore,
  saveSendingWallet,
  type SavedWallets,
  type L1Wallet,
  type PlatformErrors,
  type WalletPlatform,
  until,
} from "@obsidion/front-core/headless"
import { bridgeCharged, isUnreachable } from "./bridgeChains"
import { isFundingRefusal, runFundingPreflight, UNKNOWN_CAPACITY } from "./fundingPreflight"
import {
  bridgeInTransition,
  bridgeQuoteKey,
  quoteRefusal,
  type BridgeInEvent,
  type BridgeInFailure,
  type BridgeInState,
  type BridgeInStep,
} from "./bridgeInTransition"

export const REPRICE_PERCENT = 1n

export type OriginReader = Pick<PublicClient, "waitForTransactionReceipt" | "getTransactionCount">

export interface BridgeInDeps {
  l1Wallet: Pick<L1Wallet, "view" | "clients">
  platform: Pick<WalletPlatform, "errors" | "l1Wallet">
  quote: (request: BridgeInQuoteRequest) => QueryEntry<BridgeInQuote>
  reader: (chainId: number) => OriginReader
  allowance: (
    chainId: number,
    token: Address,
    owner: Address,
    spender: Address,
  ) => QueryEntry<bigint>
  depositFee: (token: string) => Promise<string>
  bridgeIns: Pick<BridgeIns, "start" | "markSent" | "apply" | "list">
  contacts?: SavedWallets | null
  track: () => void
  now: () => number
  initial: BridgeInState
  report?: PlatformErrors["report"]
}

export interface BridgeInInputs {
  onSent: (originTxHash: Hex) => void
}

export interface BridgeInReview {
  request: BridgeInQuoteRequest
  fresh: boolean
  balance?: bigint
  fixed: boolean
}

export interface BridgeInSend {
  cleared: boolean
  key: string
  reviewed: BridgeInQuote
  request: BridgeInQuoteRequest
  fixed: boolean
  balance?: bigint
  recipient: () => Promise<Address | undefined>
  units: { symbol: string; inputDecimals: number; outputSymbol: string; outputDecimals: number }
  feeUsd: (quote: BridgeInQuote) => string | undefined
  pays?: BridgeInPays
  walletName?: string
  admit: (quote: BridgeInQuote) => DepositAdmission
  capacity?: PortalCapacityStore
  depositFee: { shown: string; row: string }
}

export interface BridgeInFlow {
  state: ReadonlyStore<BridgeInState>
  start(signal: AbortSignal): void
  go(step: BridgeInStep): void
  type(side: "from" | "to", text: string, maxed?: boolean): void
  pickChain(chain: number, token?: string): void
  pickToken(token: string): void
  quote(request: BridgeInQuoteRequest): QueryEntry<BridgeInQuote>
  review(review: BridgeInReview): Promise<void>
  send(send: BridgeInSend): Promise<void>
}

type SendAnswer = { from: "wallet" | "chain"; hash: Hex } | { from: "dropped" }

function grantOf(data: Hex): { spender: Address; amount: bigint } | undefined {
  try {
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data })
    if (functionName !== "approve" || args[1] === 0n) return undefined
    return { spender: args[0], amount: args[1] }
  } catch {
    return undefined
  }
}

const originOf = (r: BridgeInQuoteRequest) => `${r.originChainId}:${r.inputToken}`

export function openBridgeInFlow(deps: BridgeInDeps, latest: () => BridgeInInputs): BridgeInFlow {
  const { l1Wallet, platform, bridgeIns, now } = deps
  const report = deps.report ?? platform.errors.report
  const state = memoryStore<BridgeInState>(deps.initial)
  const dispatch = (event: BridgeInEvent) => state.set(bridgeInTransition(state.get(), event))
  let ended = new AbortController().signal
  let bridged: Hex | undefined
  let asked = 0

  const track = async (id: string, depositor: Address, hash: Hex, send: BridgeInSend) => {
    if (!send.pays)
      saveSendingWallet(deps.contacts, { address: depositor, walletName: send.walletName }, now)
    if (!ended.aborted) {
      dispatch({ type: "sent", id })
      latest().onSent(hash)
    }
    try {
      await bridgeIns.markSent(id, hash)
      deps.track()
    } catch (e) {
      report(e, "deposit:bridge-in")
    }
  }

  return {
    state: state.readonly,
    start(signal) {
      ended = signal
      let account = l1Wallet.view.get().account
      const off = l1Wallet.view.subscribe(() => {
        const next = l1Wallet.view.get().account
        if (next === account) return
        account = next
        dispatch({ type: "depositor" })
      })
      signal.addEventListener("abort", off)
    },
    go: (step) => dispatch({ type: "go", step }),
    type: (side, text, maxed) => dispatch({ type: "typed", side, text, maxed }),
    pickChain: (chain, token) => dispatch({ type: "chain", chain, token }),
    pickToken: (token) => dispatch({ type: "token", token }),
    quote(request) {
      const entry = deps.quote(request)
      const key = bridgeQuoteKey(request)
      return {
        name: entry.name,
        get: () => entry.get(),
        // eslint-disable-next-line local/listener-set -- ZKM-1978
        subscribe: (listener) => entry.subscribe(listener),
        refresh: () => entry.refresh(),
        async read(signal) {
          try {
            const quote = await entry.read(signal)
            if (!signal?.aborted)
              dispatch({ type: "priced", key, origin: originOf(request), quote })
            return quote
          } catch (e) {
            if (!signal?.aborted) dispatch({ type: "refused", key, refusal: quoteRefusal(e) })
            throw e
          }
        },
      }
    },
    async review({ request, fresh, balance, fixed }) {
      if (!fresh) return dispatch({ type: "go", step: "progress" })
      const id = ++asked
      const key = bridgeQuoteKey(request)
      dispatch({ type: "reviewing", on: true })
      try {
        const quote = await deps.quote(request).read(ended)
        if (id !== asked || ended.aborted) return
        const fits = balance === undefined || bridgeCharged(quote, fixed) <= balance
        dispatch({ type: "reviewed", key, origin: originOf(request), quote, fits })
      } catch (e) {
        if (id !== asked || ended.aborted) return
        dispatch({ type: "refused", key, refusal: quoteRefusal(e) })
        dispatch({ type: "reviewing", on: false })
      }
    },
    async send(send) {
      const { reviewed, request, fixed, balance } = send
      const account = request.depositor
      const admission = send.admit(reviewed)
      if (bridged || state.get().sending || admission.problem || !send.cleared) return
      dispatch({ type: "sending", from: account })
      let started: string | undefined
      let failure: BridgeInFailure | undefined
      try {
        await runFundingPreflight({
          store: send.capacity,
          required: admission.required,
          unknownCapacity: UNKNOWN_CAPACITY,
          shownFee: send.depositFee.shown,
          freshFee: await deps.depositFee(send.depositFee.row),
          now,
        })
        const to = await send.recipient()
        if (!to) return
        const charged = bridgeCharged(reviewed, fixed)
        const sendRequest: BridgeInQuoteRequest = {
          originChainId: request.originChainId,
          inputToken: request.inputToken,
          destinationChainId: request.destinationChainId,
          outputToken: request.outputToken,
          outputSymbol: request.outputSymbol,
          ...(request.filledAs && { filledAs: request.filledAs }),
          depositor: account,
          recipient: to,
          ...(fixed
            ? { outputAmount: request.outputAmount! }
            : { inputAmount: reviewed.inputAmount }),
        }
        const quoteSend = () => deps.quote(sendRequest).read(ended)
        const worse = (q: BridgeInQuote) =>
          !!send.admit(q).problem ||
          q.maxInputAmount * 100n > charged * (100n + REPRICE_PERCENT) ||
          (!fixed && q.outputAmount * 100n < reviewed.outputAmount * (100n - REPRICE_PERCENT)) ||
          (balance !== undefined && q.maxInputAmount > balance)
        const reprice = (quote: BridgeInQuote) =>
          dispatch({ type: "repriced", key: send.key, quote })
        let fresh = await quoteSend()
        if (worse(fresh)) return reprice(fresh)
        const chainId = request.originChainId
        const { walletClient, chain } = await l1Wallet.clients(chainId, account)
        const reader = deps.reader(chainId)
        let call = fresh.txs.at(-1)
        if (!call) return
        const approvals = fresh.txs.slice(0, -1)
        for (const tx of approvals) {
          const signed = walletClient.sendTransaction({
            account,
            chain,
            to: tx.to,
            data: tx.data,
            value: tx.value,
          })
          const landed = signed.then(async (hash) => {
            const receipt = await reader.waitForTransactionReceipt({ hash })
            if (receipt.status !== "success")
              throw new WalletError("tx.failed", `Approval ${hash} reverted`)
            return "wallet" as const
          })
          const grant = grantOf(tx.data)
          const answered = new AbortController()
          let granted: Promise<true | undefined> = Promise.resolve(undefined)
          if (grant) {
            const entry = deps.allowance(chainId, tx.to, account, grant.spender)
            const before = entry.get()
            granted = until(
              entry,
              (read) =>
                (read !== before &&
                  read.status === "ready" &&
                  !read.refreshing &&
                  read.error === undefined &&
                  read.value >= grant.amount) ||
                undefined,
              AbortSignal.any([answered.signal, ended]),
            )
            entry.refresh()
          }
          const first = await Promise.race([
            landed,
            granted.then((reached) => (reached ? ("chain" as const) : landed)),
          ]).finally(() => answered.abort())
          if (first === "chain") void bestEffort("unknown", landed)
        }
        if (approvals.length > 0) {
          const approved = fresh
          fresh = await quoteSend()
          call = fresh.txs.at(-1)
          if (
            !call ||
            worse(fresh) ||
            fresh.maxInputAmount > approved.maxInputAmount ||
            !isAddressEqual(call.to, approved.txs.at(-1)!.to)
          )
            return reprice(fresh)
        }
        const nonceHint = await reader.getTransactionCount({
          address: account,
          blockTag: "pending",
        })
        const feeUsd = send.feeUsd(fresh)
        const filled = sendRequest.filledAs ?? sendRequest.outputToken
        const sweepFee = isAddressEqual(filled as Address, send.depositFee.row as Address)
          ? parseUnits(send.depositFee.shown, send.units.outputDecimals).toString()
          : undefined
        started = (
          await bridgeIns.start({
            originChainId: chainId,
            depositor: account,
            recipient: to,
            ...send.units,
            outputToken: filled,
            quote: fresh,
            ...(feeUsd !== undefined && { feeUsd }),
            nonceHint,
            startTime: now(),
            ...(send.pays && { pays: send.pays }),
            ...(sweepFee !== undefined && { sweepFee }),
          })
        ).id
        const signed = walletClient.sendTransaction({
          account,
          chain,
          to: call.to,
          data: call.data,
          value: call.value,
        })
        const id = started
        const answered = new AbortController()
        const wallet = signed.then((hash): SendAnswer => ({ from: "wallet", hash }))
        const recorded = until(
          bridgeIns.list,
          ({ records }): SendAnswer | undefined => {
            const record = records.find((r) => r.id === id)
            if (record?.originTxHash) return { from: "chain", hash: record.originTxHash }
            return record && record.status !== "signing" ? { from: "dropped" } : undefined
          },
          AbortSignal.any([answered.signal, ended]),
        )
        const answer = await Promise.race([wallet, recorded.then((a) => a ?? wallet)]).finally(() =>
          answered.abort(),
        )
        if (answer.from !== "wallet") void bestEffort("unknown", signed)
        if (answer.from === "dropped") return
        bridged = answer.hash
        await track(started, account, answer.hash, send)
      } catch (e) {
        if (started && !bridged && platform.l1Wallet.isRejection(e))
          void bestEffort("unknown", bridgeIns.apply(started, [{ type: "dropped", at: now() }]))
        if (isFundingRefusal(e))
          failure = e.code === "deposit.capacityChanged" ? "capacity" : "fee-changed"
        else if (isUnreachable(e)) failure = "unreachable"
        else if (!platform.l1Wallet.isRejection(e) && !ended.aborted) report(e, "deposit:bridge-in")
      } finally {
        dispatch({ type: "stopped", failure })
      }
    },
  }
}
