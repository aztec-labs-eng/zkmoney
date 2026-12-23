import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  WalletError,
  accountKitOf,
  deriveSwapEscrowRecoverySalt,
  executorRail,
  lapTimer,
  memoryStore,
  tokenMetadata,
  type AddressScreener,
  type ChainReads,
  type QueryEntry,
  type QueryFactory,
  type ReadonlyStore,
  type TokenServices,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import {
  EXECUTOR_UNWRAP_ADAPTERS,
  EXECUTOR_UNWRAP_BRIDGE,
  RAIL_REGISTERED,
  acrossOutRoute,
  buildExecutorAcrossOut,
  buildExecutorUnwrap,
  executorAcrossOutAdapters,
  nextOperationId,
  quoteExecutorAcrossOut,
  quoteExecutorUnwrap,
  tipsExceedAmount,
  type AcrossOutToken,
  type ObsidionAccount,
} from "@obsidion/sdk"
import { formatUnits, type Address, type Hex } from "viem"
import { fmt } from "../../fmt"
import { assetFigure } from "../../format"
import copy from "../../withdraw/investWithdraw.copy"
import { flowCancelled } from "../../operations/flowCancelled"
import { runOperation } from "../../operations/operations"
import { l2TokenService } from "../../token/l2TokenService"
import type { SipaAddresses } from "../deposit/sipaAddresses"
import { ethRefundAddress } from "./bridgeOut"
import type { BridgeOutConfig } from "./bridgeOutQuote"
import {
  assertRecipientAllowed,
  noteSponsoredMine,
  runBurn,
  sessionSwapRecoverer,
  withdrawalOptions,
  type RescanToken,
  type WithdrawSession,
} from "./withdrawGateway"
import {
  investWithdrawTransition,
  type InvestWithdrawEvent,
  type InvestWithdrawQuote,
  type InvestWithdrawRequest,
  type InvestWithdrawState,
} from "./investWithdraw"

type InvestChain = WithdrawSession["page"]["chain"] & Pick<ChainReads, "spotAssets">

/** The session an investing asset's withdrawal runs in. */
export type InvestWithdrawSession = WithdrawSession & {
  page: WithdrawSession["page"] & {
    chain: InvestChain
    tokenServices: TokenServices
    config: Pick<BridgeOutConfig, "features">
  }
  /** Hands out a deposit address of the wallet's own, which an Across refund lands on. */
  sipaAddresses: Pick<SipaAddresses, "depositAddress"> | null
}

/** The page's facts an investing asset's quote reads. */
type InvestQuotePage = {
  chain: InvestChain
  config: { l1ChainId: number } & Pick<BridgeOutConfig, "features">
}

/** The profile's name of the Across chain `chainId`. */
const acrossChainName = (page: Pick<InvestQuotePage, "config">, chainId: number) =>
  page.config.features.across?.chains.find((chain) => chain.chainId === chainId)?.name ??
  String(chainId)

export type InvestWithdrawQuotes = (
  request: InvestWithdrawRequest,
) => QueryEntry<InvestWithdrawQuote>

/**
 * The asset the profile's `id` names, where its burn's route runs, and its protocol fee. Ethereum
 * takes the executor's unwrap, and another chain its Across deposit of `token`, swapped first to
 * USDC or USDT.
 */
async function unwrapRail(
  chain: InvestChain,
  id: string,
  bridged: AcrossOutToken | undefined,
  signal?: AbortSignal,
) {
  const asset = (await chain.spotAssets.read(signal)).find((held) => held.id === id)
  if (!asset) throw new WalletError("invariant", `no investing asset ${id}`)
  // The adapter unwraps wrapped ether alone: another token sent through it would stay in it.
  if (asset.held.tuple.bridgeKey !== EXECUTOR_UNWRAP_BRIDGE) {
    throw new WalletError("config.invalid", `${id} is not wrapped ether`)
  }
  const adapters = bridged ? executorAcrossOutAdapters("WETH", bridged) : EXECUTOR_UNWRAP_ADAPTERS
  const rail = await executorRail(chain, asset.held.tuple, adapters)
  if (!rail) throw new WalletError("config.invalid", `no executor withdraws ${id} there`)
  return { asset, ...rail }
}

/**
 * What a withdrawal of an investing asset costs and pays, priced by simulating its release: as ETH
 * to the recipient on Ethereum, else to Across for `token` on `chainId`, swapped first to USDC or
 * USDT. Each read prices it again. Throws `move.tipsExceedAmount` when the fees leave nothing.
 */
export function investWithdrawQuotes(
  query: QueryFactory,
  page: InvestQuotePage,
): InvestWithdrawQuotes {
  return query<[InvestWithdrawRequest], InvestWithdrawQuote>("investWithdrawQuote", {
    load: async ({ asset, amount, recipient, chainId, token }, signal) => {
      const bridged = chainId !== page.config.l1ChainId
      const route = bridged ? acrossOutRoute(token, chainId) : undefined
      if (bridged && !route) throw new WalletError("invariant", `no ${token} route to ${chainId}`)
      if (!bridged && token !== "ETH") throw new WalletError("invariant", `${token} on Ethereum`)
      const { deployment, fee } = await unwrapRail(
        page.chain,
        asset,
        bridged ? token : undefined,
        signal,
      )
      const eth = { chainId: BigInt(page.config.l1ChainId) }
      if (route) {
        const quote = await quoteExecutorAcrossOut(page.chain.l1Client(), eth, deployment, {
          source: "WETH",
          token,
          chainId,
          amount,
          proverTip: 0n,
          fee,
          acrossApiUrl: page.config.features.across?.apiUrl,
        })
        const { tip, acrossFeeSource, amountOut, minReceived } = quote
        if (amountOut === undefined || minReceived === undefined) {
          throw tipsExceedAmount(amount, tip.relayerTip + fee + acrossFeeSource)
        }
        return {
          amount,
          networkFee: tip.relayerTip,
          relayerFloor: tip.minPayout,
          protocolFee: fee,
          bridgeFee: acrossFeeSource,
          receives: amountOut,
          output: { token, decimals: route.outputDecimals },
          across: { fee: quote.acrossFee, conversionMinOut: quote.conversionMinOut, minReceived },
        }
      }
      const { tip, amountOut } = await quoteExecutorUnwrap(page.chain.l1Client(), eth, deployment, {
        amount,
        proverTip: 0n,
        fee,
        recipient: recipient as Address,
      })
      if (amountOut === undefined) throw tipsExceedAmount(amount, tip.relayerTip + fee)
      return {
        amount,
        networkFee: tip.relayerTip,
        relayerFloor: tip.minPayout,
        protocolFee: fee,
        bridgeFee: 0n,
        receives: amountOut,
        output: { token: "ETH", decimals: 18 },
      }
    },
    stale: 0,
  })
}

/**
 * Burns `quote.amount` of an investing asset for `recipient`: the release unwraps it and pays ETH
 * in one L1 transaction, and the relayer's tip and the protocol fee come out of the burn. To another
 * chain, the release deposits it to Across in place of the unwrap, swapped first for USDC or USDT.
 * Across refunds WETH it does not fill to a deposit address of the wallet's own, whose sweep brings
 * it back into the asset, and USDC or USDT to the recovery account. Fees the reviewed quote no
 * longer covers, or a swap that now returns less, refuse with `move.quoteChanged` before anything
 * is signed. Resolves once the burn is sent, mined or not.
 */
export function submitInvestWithdrawal(
  deps: {
    session: InvestWithdrawSession
    screener: AddressScreener
    quotes: InvestWithdrawQuotes
  },
  request: InvestWithdrawRequest,
  quote: InvestWithdrawQuote,
  symbol: string,
): Promise<WithdrawalRecord> {
  const { session, screener } = deps
  const { page } = session
  const { chain } = page
  const recipient = request.recipient as Address
  const amount = quote.amount
  const operationId = nextOperationId("withdraw")
  const bridged = request.chainId !== page.config.l1ChainId
  const network = bridged ? acrossChainName(page, request.chainId) : undefined
  const summary = network ? fmt(copy.summaryTo, { network }) : copy.summary
  return runOperation(
    session,
    flowCancelled(page.platform),
    { operationId, flow: "withdraw", summary },
    async (op) => {
      const kit = { screener, session, ...(await accountKitOf(session)) }
      const { account } = kit
      await assertRecipientAllowed(screener, recipient, bridged ? request.chainId : undefined)
      const { asset, deployment } = await unwrapRail(
        chain,
        request.asset,
        bridged ? request.token : undefined,
      )
      const figure = assetFigure(amount, asset.decimals, symbol)
      op.describe(
        network
          ? fmt(copy.summaryAmountTo, { amount: figure, network })
          : fmt(copy.summaryAmount, { amount: figure }),
      )
      // The burn pays the reviewed fees, so only a relayer that now takes more than the reviewed
      // tip, a changed protocol fee, or a bridge that now keeps more, sends the person back to review.
      const fresh = await deps.quotes({ ...request, amount }).read()
      if (
        fresh.relayerFloor > quote.networkFee ||
        fresh.protocolFee !== quote.protocolFee ||
        (fresh.across?.fee ?? 0n) > (quote.across?.fee ?? 0n) ||
        (fresh.across?.conversionMinOut ?? 0n) * 100n <
          (quote.across?.conversionMinOut ?? 0n) * (100n - INVEST_REPRICE_PERCENT)
      ) {
        throw new WalletError("move.quoteChanged", request.asset)
      }
      const cap = await chain.txAmountCap(asset.held.portal as Address).read()
      if (amount > cap) throw new WalletError("move.overNetworkLimit", `${amount} over ${cap}`)
      const token = await l2TokenService(page, account, asset.l2Token)
      token.setTeeSigner(await chain.teeSignerOfToken(asset.l2Token))
      if ((await token.getBalance()) < amount) throw new WalletError("move.overspent")
      const [recoverer, unit, sponsor] = await Promise.all([
        chain.oxideTuple.read().then((tuple) => sessionSwapRecoverer(session, tuple)),
        tokenMetadata(page, asset.held.underlying as Address),
        page.sponsors.context(kit, RAIL_REGISTERED),
      ])
      const nonce = Fr.random().toString() as Hex
      const executor = deployment.executor.address as Address
      const burnArgs = {
        from: account.getAddress(),
        amount,
        proverTip: 0n,
        relayerTip: quote.networkFee,
        fee: quote.protocolFee,
        recipient,
        recovery: {
          account: recoverer.account,
          salt: deriveSwapEscrowRecoverySalt(recoverer.secret, nonce),
        },
        nonce,
      }
      const { across } = quote
      const swapped = bridged && request.token !== "ETH"
      const refundTo = !across
        ? undefined
        : swapped
        ? recoverer.account
        : await ethRefundAddress(session)
      const { operation } =
        across && refundTo
          ? buildExecutorAcrossOut(deployment, {
              ...burnArgs,
              source: "WETH",
              token: request.token,
              chainId: request.chainId,
              acrossFee: across.fee,
              conversionMinOut: across.conversionMinOut,
              refundTo,
            })
          : buildExecutorUnwrap(deployment, burnArgs)
      const bridgeOut = refundTo && {
        provider: "across" as const,
        chainId: request.chainId,
        chainName: network!,
        minReceived: across!.minReceived.toString(),
        acrossFee: across!.fee.toString(),
        nonce,
        relayerTip: quote.networkFee.toString(),
        executor,
        refundTo,
      }
      const { record, result } = await runBurn({
        op,
        session,
        record: {
          recipient,
          recipientProvenance: "saved-recipient",
          amount: formatUnits(amount, asset.decimals),
          rawAmount: amount.toString(),
          // A swapped withdrawal's release tip is its bridge-out's, as the rescan reads it.
          relayerTip: swapped ? "0" : quote.networkFee.toString(),
          ...(quote.protocolFee > 0n ? { withdrawalFee: quote.protocolFee.toString() } : {}),
          tokenSymbol: unit.symbol,
          tokenDecimals: asset.decimals,
          phase: "submitting",
          startTime: page.now(),
          deployment: {
            portal: asset.held.portal as Hex,
            l2Token: asset.l2Token,
            executor: executor as Hex,
          },
          ...(swapped
            ? {
                swapOutput: request.token,
                swapOutputDecimals: quote.output.decimals,
                bridgeOut: { ...bridgeOut!, acrossFeeSource: quote.bridgeFee.toString() },
              }
            : {
                executorUnwrap: { executor, nonce },
                ...(bridgeOut && { bridgeOut }),
              }),
        },
        burn: (_record, onTxHash) =>
          token.exitToL1PrivateSponsored(
            EthAddress.fromString(executor),
            amount.toString(),
            sponsor,
            {
              operationId,
              userAccount: account,
              useRawAmount: true,
              withdrawal: {
                ...withdrawalOptions(chain.l1Client(), asset.held.tuple),
                multiStep: { operation, executor: deployment.executor },
              },
              onTxHash,
            },
          ),
      })
      // A burn sent but not yet mined is left to the chain, and the tracker follows its record.
      if (result) noteSponsoredMine(kit, sponsor)
      return record
    },
  )
}

/** How far a send's fresh swap floor may land below the review's before the review shows it. */
const INVEST_REPRICE_PERCENT = 1n

export interface InvestWithdrawFlow {
  state: ReadonlyStore<InvestWithdrawState>
  start(signal: AbortSignal): void
  review(): void
  back(): void
  /** Sends the reviewed withdrawal. Resolves to whether its burn went out. */
  confirm(request: InvestWithdrawRequest, quote: InvestWithdrawQuote): Promise<boolean>
}

/**
 * An Invest withdraw sheet's steps and its burn. A burn that does not go out returns to the review:
 * a passkey the person closed says nothing, a fee that rose shows the new quote, and anything else
 * is reported. The confirm and a burn that went out send the withdraw funnel's steps.
 */
export function openInvestWithdrawFlow(
  session: InvestWithdrawSession & { investWithdrawQuote: InvestWithdrawQuotes },
  latest: () => {
    screener: AddressScreener
    symbol: string
    /** Prices the sheet's withdrawal again, so the review shows what it costs now. */
    requote(): void
    cancelled(error: unknown): boolean
    failed(error: unknown): void
  },
): InvestWithdrawFlow {
  const state = memoryStore<InvestWithdrawState>({ phase: "form" })
  const dispatch = (event: InvestWithdrawEvent) =>
    state.set(investWithdrawTransition(state.get(), event))
  return {
    state: state.readonly,
    start() {},
    review: () => dispatch({ type: "review" }),
    back: () => dispatch({ type: "back" }),
    async confirm(request, quote) {
      if (state.get().phase !== "review") return false
      dispatch({ type: "confirm" })
      const { telemetry } = session.page.platform
      telemetry.event("withdraw_confirmed", { asset: request.asset })
      const elapsed = lapTimer(session.page.now)
      const { screener, symbol, requote, cancelled, failed } = latest()
      const quotes = session.investWithdrawQuote
      try {
        const record = await submitInvestWithdrawal(
          { session, screener, quotes },
          request,
          quote,
          symbol,
        )
        // `submitting`: sent, receipt pending. Only a mined burn's duration spans confirm to mine.
        const mined = record.phase !== "submitting"
        telemetry.event("withdraw_submitted", {
          asset: request.asset,
          duration_ms: mined ? elapsed() : undefined,
        })
        return true
      } catch (error) {
        const requoted = error instanceof WalletError && error.code === "move.quoteChanged"
        if (requoted) requote()
        else if (!cancelled(error)) failed(error)
        dispatch({ type: "stopped", requoted })
        return false
      }
    },
  }
}

/**
 * Each investing asset's token, for the withdrawal rescan: a fresh device rebuilds the asset's
 * withdrawals from it, stamped with the asset's deployment.
 */
export async function investRescanTokens(
  page: { chain: Pick<ChainReads, "spotHoldings">; tokenServices: TokenServices },
  account: ObsidionAccount,
): Promise<RescanToken[]> {
  const assets = await page.chain.spotHoldings.read()
  return Promise.all(
    assets.map(async ({ id, held }) => ({
      tokenService: await l2TokenService(page, account, held.l2Token),
      tuple: held.tuple,
      label: id,
    })),
  )
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    investWithdrawQuote: InvestWithdrawQuotes
  }
}
