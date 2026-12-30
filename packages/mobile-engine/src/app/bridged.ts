// The signed-in Session's Stores and payments, as the app reaches them by name.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  derived,
  loadRecords,
  normalizeTag,
  recordBurnDuration,
  savingsMoveFigure,
  typedAmountBucket,
  upsertSavedL1WalletContact,
  type Contacts,
  within,
  type OperationRecord,
  type PaylinkRecord,
  type QueryEntry,
  type Session,
} from "@obsidion/front-core/headless"
import {
  sendToContact,
  type SendSession,
} from "@obsidion/wallet-features/flows/contacts/contactPay"
import { fireRequestPaid } from "@obsidion/wallet-features/flows/requestOpened"
import {
  createSponsoredLink,
  recoverSponsoredLink,
  voucherAvailable,
  type CreateLinkSession,
} from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import {
  submitSponsoredWithdrawal,
  type WithdrawSession,
} from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import { submitBridgeOut } from "@obsidion/wallet-features/flows/withdraw/bridgeOut"
import { submitFreshAddressWithdrawal } from "@obsidion/wallet-features/flows/withdraw/freshAddressGateway"
import {
  bridgeOutSendable,
  type BridgeOutReads,
} from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import type { AddressScreener } from "@obsidion/front-core/headless"
import { formatUnits, getAddress, isAddress, parseUnits } from "viem"
import type { BridgedActions, BusyWork, OperationView, PaymentRun } from "../protocol"
import { withdrawFromInvest, type InvestWithdrawDeps } from "./investWithdraw"
import { moveSavings, type SavingsMoveSession } from "./savingsMove"
import type { Bridged } from "./storeBridge"
import {
  bridgeAsk,
  etherfiAcceptsChain,
  parseBaseUnits,
  parseProverTip,
  reportedWithdrawal,
  withdrawalSwap,
  type PayoutReads,
  type RouteDeps,
} from "./withdraw"

// ponytail: the app draws no token logo; the wallet token is a dollar.
const WALLET_ASSET = { logo: "" }
/** How long a payment waits on the fee read before it leaves the payment to the node. */
export const FEE_READ_MS = 15_000

/**
 * A flow that pays, by the Operation it records. `link` hears a paylink's address once the create
 * names it, before its passkey prompt. `about` says what the payment moves when its params don't:
 * a claim's or a cancel's amount is the link's, and a Savings move's direction.
 */
export interface BridgedPayment<K extends BusyWork> {
  flow: string
  run(
    params: BridgedActions[K]["params"],
    link: (url: string) => void,
    /** Holds the payment at its passkey until it resolves (`sendToContact`'s `confirmGate`). */
    gate?: Promise<unknown>,
  ): Promise<BridgedActions[K]["result"]>
  about?(
    params: BridgedActions[K]["params"],
  ): Pick<PaymentRun, "amount" | "tag" | "move" | "vault" | "address" | "chainId" | "gas">
}

/** The payments a Session runs itself. A paylink's claim runs on the page's link (`linkClaim.ts`). */
export type SessionWork = Exclude<BusyWork, "claimPaylink">

/** What a Session bridges: its Stores, and the flows that pay, which the engine runs one at a time. */
export interface BridgedSession {
  stores: Pick<Bridged["stores"], "operations">
  payments: { [K in SessionWork]: BridgedPayment<K> }
  /**
   * Readies a payment, before its passkey: refuses it with `sponsorship.feesTooHigh` while network
   * fees are above what the ClaimFPC pays, then gives the Session's token what a payment needs and a
   * balance read does not: its TEE signer.
   */
  prepare(): Promise<unknown>
  /**
   * The payment an earlier page ran, rebuilt from its Operation, while this page has yet to show
   * how it ended: one still running, or one whose ending came after `pageStart`. Only a payment
   * Wallet carried, past its passkey, comes back: before that its sheet said how it ended.
   */
  lastPayment(pageStart: number): Promise<PaymentRun | undefined>
}

export interface BridgedDeps {
  /** Gives the Session's token its TEE signer. */
  prepare(): Promise<unknown>
  /**
   * Whether network fees are above what the ClaimFPC pays, from front-core's `highFees`. While they
   * are, the node refuses every payment the ClaimFPC pays.
   */
  feesTooHigh: QueryEntry<boolean>
  /** The account's name, which a payment carries. */
  tag: string
  /** What a link names its rollup by. */
  networkId: string
  /** Checks a withdrawal's recipient before its burn. */
  screener: AddressScreener
  /** Main's decimals, which a withdrawal's amount is typed in. */
  decimals: number
  /** Where a withdrawal's recipient is saved, so the app offers it again. */
  book: Pick<Contacts, "upsertL1WalletContact">
  /** The paylink this account made that its activity lists as `id`. */
  madeLink(id: string): PaylinkRecord | undefined
  /** What a withdrawal can arrive as, and the price its swap commits to. */
  payout: PayoutReads
  /** An investing asset's line as the `invest` Store shows it, which its withdrawal reads. */
  investLine: InvestWithdrawDeps["line"]
}

/** An Operation's fields that the app reads. */
const operationView = (r: OperationRecord): OperationView => ({
  operationId: r.operationId,
  flow: r.flow,
  state: r.state,
  startedAt: r.startedAt,
  ...(r.txHash && { txHash: r.txHash }),
  ...(r.failure && { failure: { code: r.failure.code } }),
  ...(r.endedAt !== undefined && { endedAt: r.endedAt }),
})

/** The request that pays, by the flow its Operation records. */
const WORK: Record<string, BusyWork> = {
  "send": "send",
  "paylink-create": "createPaylink",
  "withdraw": "withdraw",
  "paylink-claim": "claimPaylink",
  "paylink-reclaim": "cancelPaylink",
  "savings": "moveSavings",
}

/**
 * What an Operation the page's payments recorded pays: a send's transfer and a claim's or a cancel's
 * payout name it, a paylink's link record holds its amount, and a withdrawal's record holds it, in
 * the units it burned. An investing asset's withdrawal records the same flow as one of dollars, and
 * its record's unwrap tells it apart. A send that paid a request pins the account it paid, so Try
 * again pays that account or nothing. A Savings move's burn names its move, which says what it took
 * from or gave the wallet.
 */
async function paidBy(
  session: Pick<CreateLinkSession, "paylinks"> &
    Pick<WithdrawSession, "withdrawals"> &
    Pick<Session, "moves">,
  op: OperationRecord,
): Promise<
  | (Pick<
      PaymentRun,
      | "amount"
      | "tag"
      | "requestId"
      | "requesterPin"
      | "url"
      | "address"
      | "chainId"
      | "gas"
      | "move"
      | "vault"
    > & { kind?: BusyWork })
  | undefined
> {
  if (op.flow === "withdraw" || op.flow === "savings") {
    const record = (await session.withdrawals.all()).find((r) => r.operationId === op.operationId)
    const gas = record?.stablecoinPayout?.daiForGas
    if (op.flow === "withdraw")
      return (
        record && {
          kind: record.executorUnwrap ? "investWithdraw" : "withdraw",
          amount: record.amount,
          address: record.recipient,
          ...(record.bridgeOut && { chainId: record.bridgeOut.chainId }),
          ...(gas && gas !== "0" && { gas }),
        }
      )
    const move = record && (await session.moves.get(record.localId))
    const figure = move && savingsMoveFigure(move, "main")
    return move && figure !== undefined
      ? {
          amount: formatUnits(figure, DEFAULT_DECIMALS),
          move: move.direction,
          vault: move.holdingId,
        }
      : undefined
  }
  if (op.kind === "send") {
    const { amountAtomic, token, to, toTag, requestId } = op.payload
    return {
      amount: formatUnits(BigInt(amountAtomic), token.decimals),
      ...(toTag && { tag: toTag }),
      ...(requestId && { requestId, requesterPin: to }),
    }
  }
  if (op.kind === "paylink-claim" || op.kind === "paylink-refund") {
    const { amountAtomic, token } = op.payload
    return { amount: formatUnits(BigInt(amountAtomic), token.decimals) }
  }
  const [link] = await loadRecords(
    session.paylinks.where("operation", op.operationId.toLowerCase()),
  )
  if (!link?.token) return undefined
  return {
    amount: formatUnits(link.amountAtomic, link.token.decimals),
    ...(link.paylink && { url: link.paylink }),
  }
}

export function bridgedSession(
  session: SendSession &
    CreateLinkSession &
    WithdrawSession &
    SavingsMoveSession &
    InvestWithdrawDeps["session"] &
    Pick<Session, "moves"> & { page: RouteDeps & { chain: BridgeOutReads } },
  deps: BridgedDeps,
): BridgedSession {
  const invest = { session, line: deps.investLine }
  return {
    async prepare() {
      // The node would refuse it after the passkey and the proof. A failed or slow read lets the node
      // decide.
      deps.feesTooHigh.refresh()
      const above = within(deps.feesTooHigh.read(), "network fees", { ms: FEE_READ_MS })
      if (await bestEffort("unknown", above))
        throw new WalletError(
          "sponsorship.feesTooHigh",
          "network fees are above the ClaimFPC's cap",
        )
      return deps.prepare()
    },
    async lastPayment(pageStart) {
      const [op] = (await loadRecords(session.operations.view))
        .filter((r) => !r.background && WORK[r.flow] && r.startedAt < pageStart)
        .sort((a, b) => b.startedAt - a.startedAt)
      if (!op || (op.txHash === undefined && op.provingStartedAt === undefined)) return undefined
      // An ending an earlier page heard, or a quiet one, was said already.
      if (op.endedAt !== undefined && (op.endedAt < pageStart || op.readAt === op.endedAt))
        return undefined
      const paid = await paidBy(session, op)
      if (!paid) return undefined
      return {
        kind: WORK[op.flow]!,
        flow: op.flow,
        ...paid,
        startedAt: op.startedAt,
        step: op.txHash ? "sending" : "proving",
        since: op.provingStartedAt ?? op.startedAt,
        restored: true,
        // An earlier page proved it and this one does not, so a transaction never sent stays unsent.
        ...(!op.txHash && { failure: { code: "tx.interrupted" } }),
      }
    },
    // ponytail: every listed Operation the Session keeps crosses on each change; bridge only recent
    // ones if a long history makes the message slow.
    stores: {
      operations: derived([session.operations.view], ({ records, loaded, failed }) => ({
        records: records.filter((r) => !r.background).map(operationView),
        loaded,
        failed,
      })),
    },
    payments: {
      send: {
        flow: "send",
        async run({ tag, amount, note, requestId, requesterPin }, _link, gate) {
          const payee = normalizeTag(tag)
          if (!payee) throw new WalletError("name.invalid", `"${tag}" is not a name`)
          const sent = await sendToContact(
            session,
            {
              tag: payee,
              senderTag: deps.tag,
              amountDisplay: amount,
              ...(note && { note }),
              ...(requestId && { requestId }),
              ...(requesterPin && { requesterPin }),
              // Paying someone makes them a contact; a saved contact stays as it is.
              saveContact: true,
              walletAsset: WALLET_ASSET,
              ...(gate && { confirmGate: gate }),
            },
            () => {},
          )
          // As the web's send screen counts it. A request link's send carries a pin and a contact's
          // request's doesn't, but Try again on one an earlier page left carries the address it paid.
          if (requestId && sent.txHash)
            fireRequestPaid(
              session.page.platform.telemetry,
              requesterPin ? "link" : "contact",
              typedAmountBucket(amount),
            )
          return sent
        },
      },
      createPaylink: {
        flow: "paylink-create",
        async run({ amount, note }, link) {
          const linkDeps = { rollupAddress: deps.networkId, session }
          // As the web's review sheet: the link carries a voucher whenever the allowance covers one.
          const made = await createSponsoredLink(linkDeps, amount, undefined, {
            ...(note && { memo: note }),
            senderTag: deps.tag,
            onLink: (named) => link(named.url),
            voucher: await voucherAvailable(linkDeps),
          })
          return { txHash: made.txHash, url: made.url }
        },
      },
      cancelPaylink: {
        flow: "paylink-reclaim",
        async run({ id }) {
          const url = deps.madeLink(id)?.paylink
          if (!url?.includes("#"))
            throw new WalletError(
              "invariant",
              "the activity lists no paylink this account made by that id",
            )
          const fragment = url.slice(url.indexOf("#") + 1)
          // The flow decides from the chain's time, as the web's: a cancel inside the link's window, or
          // a reclaim once it expired.
          const txHash = await recoverSponsoredLink(
            { rollupAddress: deps.networkId, session },
            fragment,
          )
          return { txHash }
        },
        about({ id }) {
          const link = deps.madeLink(id)
          return {
            amount: link
              ? formatUnits(link.amountAtomic, link.token?.decimals ?? deps.decimals)
              : "0",
          }
        },
      },
      withdraw: {
        flow: "withdraw",
        async run({ amount, address, coin, chainId, lands, proverTip: rawTip, gas: rawGas }) {
          // viem's getAddress re-checksums a mistyped address rather than refusing it.
          if (!isAddress(address))
            throw new WalletError("invariant", "the address fails its checksum")
          if (chainId !== undefined && (!lands || !/^[1-9]\d*$/.test(lands)))
            throw new WalletError("invariant", "a bridged withdrawal names what lands")
          const proverTip = parseProverTip(rawTip)
          const gas = parseBaseUnits(rawGas, "gas")
          if (chainId !== undefined && gas > 0n)
            throw new WalletError("invariant", "only a withdrawal to Ethereum takes ETH for gas")
          const recipient = getAddress(address)
          const burn = parseUnits(amount, deps.decimals)
          const { page } = session
          const withdrawDeps = { screener: deps.screener, session }
          const send = async () => {
            if (chainId === undefined) {
              const arrives = coin ?? "DAI"
              const swap = await withdrawalSwap(
                deps.payout,
                recipient,
                burn,
                arrives,
                proverTip,
                gas,
              )
              // The gas share burns on top of the amount, and the executor swaps it to ETH.
              if (swap && gas > 0n)
                return submitFreshAddressWithdrawal(
                  withdrawDeps,
                  {
                    recipient,
                    amountAtomic: burn,
                    burnAtomic: burn + gas,
                    gasAtomic: gas,
                    fundsAsset: arrives,
                    quote: { ...swap, proverTip },
                  },
                  () => {},
                )
              return submitSponsoredWithdrawal(
                withdrawDeps,
                recipient,
                burn,
                () => {},
                undefined,
                arrives,
                swap,
                proverTip,
              )
            }
            const { chain, token, ask } = await bridgeAsk(page, chainId, burn, coin, proverTip)
            if ((await deps.payout.etherfi(recipient)) && !etherfiAcceptsChain(chainId, token))
              throw new WalletError(
                "invariant",
                `an ether.fi Cash address cannot receive ${token} on chain ${chainId}`,
              )
            // As the web's send: priced again now, and one that moved against the person goes back.
            const entry = page.bridge.bridgeOutQuote(ask)
            entry.refresh()
            const quote = bridgeOutSendable({ minReceived: BigInt(lands!) }, await entry.read())
            if (!quote)
              throw new WalletError("withdraw.bridgeRepriced", "the bridge lands less now")
            return submitBridgeOut(
              withdrawDeps,
              { chain, token, quote, recipient, amountAtomic: burn, proverTip },
              () => {},
            )
          }
          const record = await reportedWithdrawal(page.platform.telemetry, page.now, send, (ms) =>
            recordBurnDuration(session.burnDurations, ms),
          )
          // The burn's hash is stamped when it is submitted.
          if (!record.l2TxHash) throw new WalletError("invariant", "the burn has no hash")
          // Best effort, as the web's: the withdrawal stands whether or not the save lands.
          // As the web's, an address on another chain is not saved as an Ethereum wallet.
          if (chainId === undefined)
            void upsertSavedL1WalletContact(deps.book, { address: record.recipient })
          return { txHash: record.l2TxHash }
        },
        // What leaves the balance: the amount and any gas share on top of it.
        about: ({ amount, address, chainId, gas }) => ({
          amount: gas
            ? formatUnits(
                parseUnits(amount, deps.decimals) + parseBaseUnits(gas, "gas"),
                deps.decimals,
              )
            : amount,
          address,
          ...(chainId !== undefined && { chainId }),
          ...(gas && { gas }),
        }),
      },
      investWithdraw: {
        flow: "withdraw",
        run: (ask) => withdrawFromInvest(invest, deps.screener, ask),
      },
      moveSavings: {
        flow: "savings",
        run: (move) => moveSavings(session, move),
        about: ({ amount, direction, holding }) => ({
          amount,
          move: direction,
          ...(holding && { vault: holding }),
        }),
      },
    },
  }
}
