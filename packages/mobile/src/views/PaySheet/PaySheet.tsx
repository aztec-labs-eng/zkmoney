import type { WithdrawCoin } from "@obsidion/mobile-engine/protocol"
import {
  coversFastTip,
  selectWithdrawalSpeed,
} from "@obsidion/wallet-features/withdraw/speedChoice"
import { defaultGas, GAS_CHIPS } from "@obsidion/wallet-features/withdraw/gasShare"
import type { WithdrawalSpeed } from "@obsidion/wallet-features/withdraw/withdrawalSpeed"
import { payeeName } from "@obsidion/wallet-features/contactName"
import payCopy from "@obsidion/wallet-features/contacts/PayConfirmForm.copy"
import shareCopy from "@obsidion/wallet-features/splits/SharePaySheet/SharePaySheet.copy"
import splitCopy from "@obsidion/wallet-features/splits/SplitLandingScreen/SplitLandingScreen.copy"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { AccessibilityInfo, Platform, Share, View } from "react-native"
import {
  Button,
  Callout,
  Disc,
  GradientSpinner,
  haptic,
  Icon,
  NoteLine,
  Pill,
  Qr,
  radius,
  Sheet,
  SheetHead,
  size,
  space,
  Text,
  themedStyles,
  useHaptic,
  usePalette,
} from "@obsidion/mobile-ds"
import { coinAmount, dollars, feeDollars, maxAmount } from "../../logic/amount/amount"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { paymentFailed } from "../../logic/failure/failure"
import { fill, sentences } from "../../logic/fill/fill"
import { shareContent } from "../../logic/links/shareContent"
import { confirmedOutcome } from "../../logic/outcome/outcome"
import {
  arrivalAsk,
  atomicAmount,
  checkAmount,
  withGas,
  payRequest,
  pricedAmount,
  shownAmount,
  type TagCheck,
} from "../../logic/pay/pay"
import {
  linkStanding,
  payeeOf,
  paymentSince,
  beatWords,
  shownLink,
  sheetBeat,
  slowFor,
  spendable,
  type EnginePayment,
  type LinkStanding,
  type SheetBeat,
} from "../../logic/payment/payment"
import type { Sends } from "../../logic/payment/sends"
import { copy as paymentCopy } from "../../logic/payment/payment.copy"
import { fixedRequestAmount, savesRequester, shareLine } from "../../logic/pay/sharePay"
import { useCopy } from "../../hooks/useCopy"
import { useEngineReply } from "../../hooks/useEngineReply"
import { networkName } from "../WithdrawScreen/WithdrawScreen"
import { gasChoice } from "../../logic/withdraw/gasChoice"
import {
  l1WalletAt,
  networkCoin,
  shortAddress,
  speedOfferSnapshot,
  withdrawCoin,
} from "../../logic/withdraw/withdraw"
import { AmountForm } from "../AmountForm/AmountForm"
import { useWithdrawNetworks, WithdrawRoute } from "../WithdrawRoute/WithdrawRoute"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { GasQuestion, shownGas } from "../GasQuestion/GasQuestion"
import { copy as noticeCopy } from "../PaymentNotice/PaymentNotice.copy"
import { PaymentOutcome } from "../PaymentOutcome/PaymentOutcome"
import { SheetSubmit, type SheetSubmitProps } from "../SheetSubmit/SheetSubmit"
import { SpeedPicker } from "../SpeedPicker/SpeedPicker"
import { copy as withdrawCopy } from "../WithdrawScreen/WithdrawScreen.copy"
import { copy } from "./PaySheet.copy"

/**
 * Where a payment goes: the account of a tag the search found or a contact's, with the request a
 * send to them pays, an Ethereum address, or a paylink.
 */
export type PayTo = (
  | { kind: "tag"; tag: string; request?: PaidRequest }
  /** `gas` is the ETH for gas the question opens with, in DAI base units; its default when absent. */
  | { kind: "address"; address: string; gas?: string }
  | { kind: "link" }
) & {
  /**
   * What the sheet opens with: the dollars of a send typed into the search, or of the payment Try
   * again repeats.
   */
  amount?: string
}

/** A contact's request, or a request link's, which the sheet opens with. */
export interface PaidRequest {
  id: string
  /** Decimal text in whole tokens. Blank or zero for a request link that asks for any amount. */
  amount: string
  note?: string
  /** A request link's: the account it was made for, which the send checks the @tag still names. */
  requesterPin?: string
  /** A split's share, which the sheet reads as the person's share of the bill, as the web's does. */
  splitShare?: true
}

interface Props {
  engine: EngineClient
  to: PayTo
  /** The signed-in account, or the last one the page reported once it holds none. */
  account: WalletAccount
  /** The page holds no account any more: iOS ended its process. */
  signedOut: boolean
  /** The balance shows as dots, as the wallet page's eye hides it. */
  hidden: boolean
  /** The phone ended the app's background time while the payment ran. */
  paused: boolean
  onClose(): void
  /** The sheet's send, which Wallet carries (src/logic/payment/sends.ts). */
  sends: Sends
  /** The person confirmed the payment, which the sheet holds until it closes. */
  onConfirmed?(): void
  /** Opens the last payment, which failed while the sheet's payment waited for it. */
  onViewLast(): void
  /** The person left the outcome the sheet became for its payment, by Close or Try again. */
  onLeftOutcome?(payment: EnginePayment | undefined): void
  /**
   * The balance is short of a request's fixed amount: Add money, then the request's sheet again once
   * the balance covers it.
   */
  onAddMoney?(): void
}

const IDLE: TagCheck = { status: "idle" }
/** No-op store used when the sheet is not showing a withdrawal form, so `fasterOffer` does not poll. */
const NO_OFFER = { get: () => undefined, subscribe: () => () => {} }
/** How often a shown price is read again: the page's swap and bridge quotes go stale as often. */
const QUOTE_REFRESH_MS = 30_000
/** How long typing rests before another chain's withdrawal is priced. */
const PRICE_PAUSE_MS = 400

/** A request's amount is what paying it sends, as on the web; one that names none is typed. */
const fixedAmount = (to: PayTo) =>
  fixedRequestAmount(to.kind === "tag" ? to.request?.amount : undefined)

/** The form the sheet opens with: a request's amount and message, or the amount `to` names. */
export const openingForm = (to: PayTo) => ({
  amount: fixedAmount(to) ?? to.amount ?? "",
  note: (to.kind === "tag" && to.request?.note) || "",
})

/**
 * Tells the page the send `form` makes to `to`, which it prepares once the form holds still, or that
 * the form makes none, which drops the send it prepared. A request's send carries its id, as its
 * confirm does.
 */
export function draftSend(
  engine: EngineClient,
  to: PayTo,
  form: { amount: string; note: string },
  balance: WalletAccount["balance"],
) {
  const tag = to.kind === "tag" ? to.tag : ""
  const asked = to.kind === "tag" ? to.request : undefined
  const request = payRequest(
    "send",
    {
      ...form,
      target: to.kind,
      tag,
      ...(asked && { requestId: asked.id }),
      ...(asked?.requesterPin && { requesterPin: asked.requesterPin }),
    },
    to.kind === "tag" ? { status: "payable", tag, typed: tag } : IDLE,
    spendable(balance, engine.payment.get()),
  )
  void engine.request("prepareSend", request?.method === "send" ? { send: request.params } : {})
}

/**
 * The pay sheet: the amount, then, for an Ethereum address with no ETH, how much of it to add for
 * gas, then the wait, first for the last payment to land when it has not, then until the passkey
 * answers, after which Wallet carries a send. A paylink's sheet shows its link from then, as the web
 * wallet's does, pending until its transaction is in a block.
 */
export function PaySheet({
  engine,
  to,
  account,
  signedOut,
  hidden,
  paused,
  onClose,
  sends,
  onConfirmed,
  onViewLast,
  onLeftOutcome,
  onAddMoney,
}: Props) {
  const styles = useStyles()
  const demo = !!engine.demo
  const payment = useSyncExternalStore(engine.payment.subscribe, engine.payment.get)
  /**
   * The payment the sheet confirmed, which waits for the last one, asks the page, and keeps its
   * reply outside the sheet: a sheet the claim sheet showed in place of shows it again.
   */
  const sent = useSyncExternalStore(sends.subscribe, sends.get)
  const went = sent?.step === "asked" ? sent : undefined
  /** The last payment failed while this one waited: the form again, which sends it now. */
  const held = sent?.step === "held"
  const waitingSince = sent && !went && !held ? sent.confirmedAt : undefined
  const askedAt = went?.at
  /** The page has not replied, or replied that it sent what Wallet now carries: the sheet waits. */
  const working = !!went && (!went.result || !!went.carried)
  const formShown = waitingSince === undefined && !working
  const { outcome, failure } = went?.result ?? {}
  const asked = to.kind === "tag" ? to.request : undefined
  const fixed = fixedAmount(to)
  // A sheet the claim sheet showed in place of returns with the form its payment was confirmed from.
  const opening = sent
    ? {
        amount: sent.request.params.amount,
        note: ("note" in sent.request.params && sent.request.params.note) || "",
      }
    : openingForm(to)
  const [amount, setAmount] = useState(opening.amount)
  const [note, setNote] = useState(opening.note)
  /** The payment as this ask last saw it, kept should iOS end the page, which empties its Stores. */
  const [last, setLast] = useState<EnginePayment>()
  // A payment confirmed now goes after the last one, out of what that one leaves.
  const balance = spendable(account.balance, payment)
  const toTag = to.kind === "tag"
  const address = to.kind === "address" ? to.address : undefined
  const tag: TagCheck = toTag ? { status: "payable", tag: to.tag, typed: to.tag } : IDLE
  const networks = useWithdrawNetworks(engine)
  /**
   * The chain the funds land on, which the person picks here: undefined is Ethereum. A sheet that
   * returns with a send's form returns on that send's chain too, or it would send the same amount
   * to Ethereum.
   */
  const [chainId, setChainId] = useState(
    sent?.request.method === "withdraw" ? sent.request.params.chainId : undefined,
  )
  const network = networks?.find((n) => n.chainId === chainId)
  /** A chain picked before the page lists it: nothing is priced or sent until it is listed. */
  const networkPending = chainId !== undefined && !network
  const fasterStore = address && formShown ? engine.store("fasterOffer") : NO_OFFER
  const speedOffer = useSyncExternalStore(fasterStore.subscribe, fasterStore.get)
  /** The speed the person picked; Fast by default while an offer stands. */
  const [pickedSpeed, setPickedSpeed] = useState<WithdrawalSpeed | undefined>(() =>
    sent?.request.method === "withdraw"
      ? sent.request.params.proverTip
        ? "faster"
        : "standard"
      : undefined,
  )
  const snapshot = speedOfferSnapshot(speedOffer)
  /** The withdrawal's own fee on a chain, from its last quote: it holds whatever the amount. */
  const [ownFee, setOwnFee] = useState<{ chainId: number; fee: bigint }>()
  const covers = coversFastTip(
    !network,
    balance && atomicAmount(amount, balance.decimals),
    network && ownFee?.chainId === network.chainId ? ownFee.fee : undefined,
    snapshot?.faster?.proverTip,
  )
  const speedAt = (baseFee?: bigint) =>
    selectWithdrawalSpeed(snapshot, pickedSpeed, covers, baseFee)
  // Off Ethereum the bridge quote prices the tip into its fee and minimum.
  const bridgedSpeed = network ? speedAt() : undefined
  const bridgedTip = bridgedSpeed?.proverTip ? bridgedSpeed.proverTip.toString() : undefined
  /** The coin the person picked: the default until they pick one the network or address takes. */
  const [picked, setPicked] = useState<WithdrawCoin | undefined>(
    sent?.request.method === "withdraw" ? sent.request.params.coin : undefined,
  )
  const landingCoin = network && networkCoin(network, picked)
  const landing = landingCoin?.symbol
  /** The ETH for gas the person picked, or sent; the default until they pick. */
  const [pickedGas, setPickedGas] = useState<bigint | undefined>(() =>
    sent?.request.method === "withdraw"
      ? BigInt(sent.request.params.gas ?? "0")
      : to.kind === "address" && to.gas !== undefined
      ? BigInt(to.gas)
      : undefined,
  )
  /** The person went on from the amount to the question of ETH for gas. */
  const [asking, setAsking] = useState(false)
  // Another chain's quote is for a spendable amount after typing rests and the speed is known, and
  // refreshes while shown.
  const over = checkAmount(amount, balance) === "over"
  const typed = network && !over && !bridgedSpeed?.loading ? pricedAmount(amount) : undefined
  const quoted = useEngineReply(
    engine,
    "quoteWithdrawal",
    address && !networkPending && formShown
      ? {
          address,
          chainId: network?.chainId,
          ...(landing && { coin: landing }),
          ...(typed && { amount: typed }),
          ...(typed && bridgedTip && { proverTip: bridgedTip }),
        }
      : undefined,
    typed ? QUOTE_REFRESH_MS : undefined,
    typed ? PRICE_PAUSE_MS : 0,
  )
  // The bridge's new price, for the next confirm to carry.
  const repriced = failure?.code === "withdraw.bridgeRepriced" ? askedAt : undefined
  useEffect(() => {
    if (repriced !== undefined) quoted.retry()
  }, [repriced])
  const offer = quoted.value?.valid ? quoted.value : undefined
  /** The withdrawal's quote is on its way. On Ethereum it says whether to ask about ETH for gas. */
  const unread = !networkPending && !quoted.value && !quoted.failure
  const gasOffer = network ? undefined : offer?.gas
  const choice = gasChoice({ GAS_CHIPS, defaultGas }, gasOffer, amount, balance, pickedGas)
  // ether.fi's answer turns on the chain and address alone: it holds while a new amount is priced.
  const [unsupportedOn, setUnsupportedOn] = useState<number>()
  useEffect(() => {
    if (offer && network) setUnsupportedOn(offer.unsupported ? network.chainId : undefined)
  }, [offer, network])
  const unsupported = offer ? !!offer.unsupported : !!network && unsupportedOn === network.chainId
  useEffect(() => {
    if (network && offer?.ownFee) setOwnFee({ chainId: network.chainId, fee: BigInt(offer.ownFee) })
  }, [offer, network])
  // On Ethereum the quote's fee is the base fee, and the chosen tip adds to it.
  const baseFeeAtomic = !network && offer?.fee !== undefined ? BigInt(offer.fee) : undefined
  const speed = bridgedSpeed ?? speedAt(baseFeeAtomic)
  const fee = network ? offer?.fee : speed.totalFeeAtomic?.toString()
  const proverTip = speed.proverTip > 0n ? speed.proverTip.toString() : undefined
  const feeText = fee && balance ? feeDollars(fee, balance.decimals) : undefined
  const tipText = proverTip && balance ? feeDollars(proverTip, balance.decimals) : undefined
  // A withdrawal pays only above its fee, which comes out of the amount.
  const belowFee = !!fee && !!balance && checkAmount(amount, { ...balance, atomic: fee }) === "ok"
  // Only an address that is no longer asked goes back to the amount by itself. A balance that dips
  // while the last payment lands says so on the question, which stays.
  const onQuestion = asking && !!choice
  useEffect(() => {
    if (asking && offer && !onQuestion) setAsking(false)
  }, [asking, offer, onQuestion])
  /** The ETH for gas on top of the amount, which only the question adds. */
  const gas = onQuestion ? choice.gas : 0n
  const lands = offer?.lands
  const minimum = offer?.minimum
  const coin = network ? landing : withdrawCoin(offer?.coins, picked)
  // Ethereum's coins come with its quote, so they stay listed while another chain is picked.
  const [ethereumCoins, setEthereumCoins] = useState<readonly WithdrawCoin[]>()
  useEffect(() => {
    if (!network && offer?.coins) setEthereumCoins(offer.coins)
  }, [network, offer])
  const coins = network?.coins ?? (ethereumCoins ?? ["DAI"]).map((c) => ({ symbol: c, label: c }))
  const swapped = !network && !!coin && coin !== "DAI"
  /** What arrives is priced: a swap, or a gas share, which goes through the same executor. */
  const priced = swapped || gas > 0n
  // On Ethereum, an address offered no coin takes no withdrawal; off it, an unsupported address takes none.
  const request =
    !unsupported && !networkPending && (network || coin)
      ? payRequest(
          "send",
          {
            amount,
            note,
            target: to.kind,
            tag: toTag ? to.tag : "",
            ...(asked && { requestId: asked.id }),
            ...(asked?.requesterPin && { requesterPin: asked.requesterPin }),
            ...(address && { address, ...(coin && { coin }) }),
            ...(fee && { fee }),
            ...(proverTip && { proverTip }),
            ...(network && { chainId: network.chainId, ...(lands && { lands: lands.atomic }) }),
            ...(gas > 0n && { gas: gas.toString() }),
          },
          tag,
          balance,
        )
      : undefined
  // A swapped withdrawal shows what arrives whenever the form shows, so a failed attempt can send again.
  const arriving = useEngineReply(
    engine,
    "quoteWithdrawalArrival",
    arrivalAsk(request, formShown),
    QUOTE_REFRESH_MS,
  )
  const arrival = arriving.value
  // Ethereum's quote names the fee of DAI alone, so a swap's or a gas share's comes with its price.
  const arrivalFee = arrival?.fee && balance ? feeDollars(arrival.fee, balance.decimals) : feeText
  // Each edit tells the page the send it makes: the page runs it up to its passkey once the form
  // holds still, so the confirm starts there.
  const edit = (next: { amount: string; note: string }) => {
    setAsking(false)
    setAmount(next.amount)
    setNote(next.note)
    draftSend(engine, to, next, account.balance)
  }
  // What leaves the balance: the amount, and any gas share on top of it.
  const figure = shownAmount(withGas(amount, gas))
  const sentGas = sent?.request.method === "withdraw" ? BigInt(sent.request.params.gas ?? 0) : 0n
  /** The confirmed payment's amount, which its wait and link show. */
  const paid = sent ? shownAmount(withGas(sent.request.params.amount, sentGas)) : figure
  const ours = askedAt === undefined ? undefined : paymentSince(payment, askedAt)
  useEffect(() => {
    if (ours) setLast(ours)
  }, [ours])
  // The page names a paylink's link before the passkey asks, and its reply comes once it is in a block.
  const link = outcome?.kind === "link" ? outcome.url : shownLink(ours ?? last)
  // A form has nothing to send from. A link stays, since the person may have shared it already.
  useEffect(() => {
    if (signedOut && !outcome && !working && !link) onClose()
  }, [signedOut, outcome, working, link, onClose])

  // Saved wallets are Ethereum wallets: another chain always names the address itself.
  const payee = payeeOf(
    { tag: toTag ? to.tag : undefined, address },
    network ? undefined : account.contacts?.l1Wallets,
  )
  const standing =
    link && linkStanding({ payment: ours, last, failure, linked: outcome?.kind === "link" })
  // Paper's M1.2 and M3.1. Once Wallet carries a send, its notice says how it ends.
  const unsent = standing
    ? standing.kind === "unsent"
      ? standing
      : undefined
    : failure && !went?.carried && paymentFailed(failure, failureCopy)
    ? { failure }
    : undefined
  const failed = sent && unsent && confirmedOutcome(sent, payee, unsent.failure, Date.now())
  useHaptic(failed && `failed:${askedAt}`, failed && "failure")

  // Try again: the step it was confirmed from again, with its amount, note and any ETH for gas
  // picked, which sends nothing until a confirm.
  const retry = () => {
    setLast(undefined)
    sends.clear()
    draftSend(engine, to, { amount, note }, account.balance)
  }
  // The page takes no payment until the last one has landed, so the store asks for this one then.
  const onConfirm = () => {
    if (!request) return
    // The share the person confirmed, or none, stays should the question come back to a new quote.
    if (onQuestion) setPickedGas(gas)
    onConfirmed?.()
    sends.pay(request)
  }
  useEffect(() => {
    if (held) haptic("failure")
  }, [held])
  const viewLast = () => {
    if (sends.cancel()) onViewLast()
  }
  // What came of the last confirm shows on the question, so going back to the amount drops it.
  const back = () => {
    sends.clear()
    setAsking(false)
  }
  // A close in the frame the payment went finds it gone, and the passkey needs the sheet.
  const cancel = () => {
    if (sends.cancel()) onClose()
  }

  // Only the amount of a send to a wallet address pins its button. Its other steps pass null.
  const unpinned = address ? null : undefined
  if (failed) {
    const leaving = (act: () => void) => () => {
      onLeftOutcome?.(ours ?? last)
      act()
    }
    return (
      <Sheet onClose={leaving(onClose)} footer={unpinned}>
        <PaymentOutcome
          outcome={failed}
          failure={unsent?.failure}
          reports={engine.reports}
          onRetry={leaving(retry)}
          announce
        />
      </Sheet>
    )
  }
  if (link && standing && standing.kind !== "unsent") {
    return (
      <Sheet onClose={onClose}>
        <Ready amount={paid} url={link} demo={demo} standing={standing.kind} paused={paused} />
      </Sheet>
    )
  }

  // A request that fixes its amount is paid as the web's share sheet pays it: its own words, no
  // message, and Add money in place of Pay while the balance is short.
  const share =
    to.kind === "tag" && asked && fixed !== undefined
      ? {
          title: fill(shareCopy.payName, { name: payeeName(account.contacts?.all ?? [], to.tag) }),
          caption: shareLine(asked, splitCopy),
          savesContact: savesRequester(account.contacts, to.tag, asked.requesterPin)
            ? fill(payCopy.savesContact, { tag: to.tag })
            : undefined,
        }
      : undefined
  const named =
    to.kind === "tag"
      ? {
          title: fill(copy.tag.title, { tag: to.tag }),
          subtitle: fill(copy.tag.subtitle, { tag: to.tag }),
        }
      : to.kind === "address"
      ? {
          title: fill(copy.address.title, { address: payee ?? "" }),
          // A named Ethereum wallet still shows its address; another chain names the network.
          subtitle:
            !network && l1WalletAt(account.contacts?.l1Wallets, to.address)?.name
              ? shortAddress(to.address)
              : fill(copy.address.subtitle, { network: networkName(network) }),
        }
      : copy.link
  const { title, subtitle } = share ? { title: share.title, subtitle: share.caption } : named
  const what = payee
    ? fill(paymentCopy.sending, { amount: paid, tag: payee })
    : fill(paymentCopy.creating, { amount: paid })
  const parts =
    sent && sentGas > 0n
      ? fill(copy.address.parts, {
          amount: shownAmount(sent.request.params.amount),
          gas: dollars(String(sentGas), 18),
        })
      : undefined
  if (waitingSince !== undefined) {
    return (
      <Sheet onClose={cancel} footer={unpinned}>
        <Wait
          beat="landing"
          since={waitingSince}
          what={what}
          parts={parts}
          paused={false}
          demo={demo}
        />
      </Sheet>
    )
  }
  if (went && working) {
    return (
      <Sheet footer={unpinned}>
        <Wait
          beat={sheetBeat(ours)}
          since={ours?.since ?? went.at}
          what={what}
          parts={parts}
          paused={paused}
          demo={demo}
          payment={ours}
        />
      </Sheet>
    )
  }

  const feeNote = tipText
    ? fill(copy.address.noteWithTip, { fee: feeText ?? "…", tip: tipText })
    : fill(copy.address.note, { fee: feeText ?? "…" })
  const swapBelowFee = tipText ? copy.address.swapBelowFeeWithTip : copy.address.swapBelowFee
  /** What there is to spend, as the sheet shows it. */
  const shownBalance = hidden
    ? copy.hidden
    : balance
    ? dollars(balance.atomic, balance.decimals)
    : "…"
  // A held payment goes with the sheet.
  const close = held ? cancel : onClose
  const arrives =
    gas > 0n
      ? copy.address.arrivesWithGas
      : tipText
      ? copy.address.arrivesWithTip
      : copy.address.arrives
  /** Over the button for a wallet address, else under it: what arrives, and what it costs. */
  const footnote = demo
    ? copy.demo.note
    : address && speed.loading
    ? undefined
    : network
    ? unsupported
      ? undefined
      : lands && feeText
      ? fill(copy.address.lands, {
          received: coinAmount(lands.atomic, lands.decimals),
          coin: lands.symbol,
          network: network.name,
          fee: feeText,
        })
      : !typed
      ? fill(copy.address.landsLater, { network: network.name })
      : minimum || quoted.failure
      ? undefined
      : // Held while the amount is priced, so the sheet keeps its size.
        fill(copy.address.lands, {
          received: "…",
          coin: landingCoin?.label ?? "",
          network: network.name,
          fee: "…",
        })
    : coin && priced && request
    ? arrival
      ? fill(arrives, {
          amount: coinAmount(arrival.atomic, arrival.decimals),
          coin,
          fee: arrivalFee ?? "…",
          gas: shownGas(gas),
          ...(tipText && { tip: tipText }),
        })
      : arrival === null
      ? swapBelowFee
      : arriving.failure
      ? undefined
      : fill(copy.address.pricing, { coin: swapped ? coin : "ETH" })
    : address
    ? quoted.failure
      ? undefined
      : priced
      ? belowFee
        ? undefined
        : fill(copy.address.landsLater, { network: networkName(network) })
      : feeNote
    : toTag
    ? undefined
    : copy.link.note
  /** What went wrong with the last confirm, on the step it was confirmed from. */
  const alerts = (
    <>
      {held && (
        <Callout
          tone="bad"
          title={copy.wait.held.title}
          body={copy.wait.held.body}
          announce
          actions={[{ title: copy.wait.held.view, onPress: viewLast }]}
        />
      )}
      {failure && (
        <FailureMessage
          failure={failure}
          reports={engine.reports}
          {...(toTag && { tag: to.tag })}
        />
      )}
    </>
  )
  const unpriced = arriving.failure && (
    <FailureMessage
      failure={arriving.failure}
      reports={engine.reports}
      // USDC and USDT need the price whatever the ETH, so None helps DAI alone.
      words={swapped ? undefined : copy.address.gasUnpriced}
      onRetry={arriving.retry}
    />
  )
  const send = fill(copy.tag.submitAmount, { amount: figure })
  const ready = !!request && (!address || !speed.loading) && (!priced || !!arrival)
  if (onQuestion) {
    const limit = over
      ? hidden
        ? copy.address.overBalanceHidden
        : fill(copy.address.overBalance, { balance: shownBalance })
      : belowFee || (arrival === null && gas === 0n)
      ? copy.address.belowFees
      : arrival === null
      ? copy.address.gasBelowFee
      : undefined
    return (
      <Sheet onClose={close} footer={unpinned}>
        <GasQuestion
          choice={choice}
          coin={coin ?? "DAI"}
          onPick={setPickedGas}
          onBack={back}
          onClose={close}
          limit={limit}
          submit={send}
          ready={ready}
          busy={!limit && (speed.loading || (priced && arrival === undefined && !arriving.failure))}
          onSubmit={onConfirm}
          footnote={limit ? undefined : footnote}
        >
          {alerts}
          {unpriced}
        </GasQuestion>
      </Sheet>
    )
  }
  /** A request's fixed amount is over the balance, which only Add money changes. */
  const addMoney =
    share && over && onAddMoney
      ? () => {
          if (held && !sends.cancel()) return
          onAddMoney()
        }
      : undefined
  const step: SheetSubmitProps = {
    submit: !balance
      ? copy.checking
      : choice
      ? copy.address.continue
      : addMoney
      ? shareCopy.addMoney
      : share
      ? splitCopy.pay
      : to.kind !== "link"
      ? request
        ? send
        : copy.tag.submit
      : copy.link.submit,
    ready: !!addMoney || ready,
    busy: !!address && checkAmount(amount, balance) === "ok" && (speed.loading || unread),
    onSubmit: choice ? () => setAsking(true) : addMoney || onConfirm,
    footnote,
    footnoteFirst: !!address,
  }
  /** The ETH for gas picked before can't go any more, and Send would leave it out. */
  const gasDropped = !!address && !network && !!offer && !choice && !!pickedGas
  /** ether.fi Cash would not credit this deposit, so Send stays off. */
  const refused = network ? unsupported : !!offer?.etherfi && !offer.coins?.length
  // A message is to be read before Send, so while one shows the button goes back under it.
  const pinned =
    !!address && !(held || failure || quoted.failure || unpriced || gasDropped || refused)
  return (
    <Sheet onClose={close} footer={pinned ? <SheetSubmit {...step} /> : unpinned}>
      <AmountForm
        title={title}
        subtitle={subtitle}
        mark={demo && <Pill label={copy.demo.pill} />}
        onClose={close}
        amount={amount}
        onAmount={(next) => edit({ amount: next, note })}
        editable={fixed === undefined}
        available={{
          text: fill(share ? shareCopy.balance : copy.available, { amount: shownBalance }),
          label: hidden
            ? fill(share ? shareCopy.balance : copy.available, { amount: copy.hiddenSpoken })
            : undefined,
        }}
        action={
          fixed !== undefined || !balance
            ? undefined
            : {
                label: copy.max,
                onPress: () => edit({ amount: maxAmount(balance.atomic, balance.decimals), note }),
              }
        }
        limit={
          addMoney
            ? undefined
            : over
            ? hidden
              ? copy.overspentHidden
              : fill(copy.overspent, { balance: shownBalance })
            : belowFee && feeText
            ? priced
              ? swapBelowFee
              : fill(copy.address.belowFee, { fee: feeText })
            : minimum && balance
            ? fill(copy.address.minimum, { amount: feeDollars(minimum, balance.decimals) })
            : undefined
        }
        message={
          address || share
            ? undefined
            : { value: note, onChange: (text) => edit({ amount, note: text }) }
        }
        {...step}
        pinned={pinned}
      >
        {share?.savesContact && <NoteLine icon="user-follow" label={share.savesContact} />}
        {alerts}
        {/* Not while the chain is pending, which would show Ethereum in its place. */}
        {address && !networkPending && (
          <WithdrawRoute
            networks={networks}
            network={network}
            onNetwork={(n) => {
              setChainId(n?.chainId)
              setPicked(undefined)
            }}
            coins={coins}
            coinsKnown={!!network || !!ethereumCoins}
            coin={coin ?? coins[0]?.symbol ?? "DAI"}
            onCoin={setPicked}
          />
        )}
        {!network && offer?.etherfi && (
          <Text variant="fine" tone="secondary">
            {offer.coins && offer.coins.length > 0
              ? copy.address.etherfi
              : copy.address.etherfiNone}
          </Text>
        )}
        {network && unsupported && (
          <Text variant="fine" tone="secondary">
            {fill(copy.address.etherfiUnsupported, { network: network.name })}
          </Text>
        )}
        {address && (
          <SpeedPicker speed={speed} decimals={balance?.decimals ?? 18} onPick={setPickedSpeed} />
        )}
        {gasDropped && (
          <Callout
            tone={gasOffer ? "neutral" : "warn"}
            title={gasOffer ? copy.address.gasDropped.held : copy.address.gasDropped.unavailable}
            body={copy.address.gasDropped.body}
            announce
            actions={gasOffer ? undefined : [{ title: noticeCopy.tryAgain, onPress: quoted.retry }]}
          />
        )}
        {quoted.failure && (
          <FailureMessage
            failure={quoted.failure}
            reports={engine.reports}
            // A bridge that couldn't price another chain's withdrawal has words of its own.
            words={
              quoted.failure.code === "bridge.quoteFailed" && !quoted.failure.unreachable
                ? undefined
                : withdrawCopy.feeFailed[quoted.failure.unreachable ? "offline" : "other"]
            }
            onRetry={quoted.retry}
          />
        )}
        {unpriced}
      </AmountForm>
    </Sheet>
  )
}

/** A beat of the wait: a payment's, or a request's on its way to a contact. */
type WaitBeat = SheetBeat | "requesting"

/**
 * The wait from the tap: the beat, and whom the payment pays. Either sheet first waits for the last
 * payment to land when it has not, and closes only then. Then either sheet holds Preparing and the
 * passkey: a send's closes once the passkey answers, and a paylink's shows its link. A request to a
 * contact waits here while it goes, and its sheet closes once the contact has it.
 */
export function Wait({
  beat,
  since,
  what,
  parts,
  paused,
  demo,
  payment,
}: {
  beat: WaitBeat
  /** When the beat began. */
  since: number
  what: string
  /** Under `what`, what its total is made of, when it is more than the amount typed. */
  parts?: string
  paused: boolean
  /** The demo runs: its passkey step is simulated, and says so. */
  demo: boolean
  /** The payment that waits, whose `phoneKey` names the phone's check in place of the passkey. */
  payment?: EnginePayment
}) {
  const styles = useStyles()
  const { color } = usePalette()
  const simulated = demo && beat === "passkey"
  const title = simulated ? copy.demo.passkey.title : beatWords(copy.wait.beat, beat, payment)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (beat !== "preparing") return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [beat])
  const slow = beat === "requesting" ? undefined : slowFor(beat, since, now)
  // VoiceOver's focus was on the sheet's button, which is gone: it hears when the sheet waits for
  // the last payment, when the passkey asks, and when a request goes.
  useEffect(() => {
    if (beat === "landing" || beat === "passkey" || beat === "requesting")
      AccessibilityInfo.announceForAccessibility(title)
  }, [beat, title])
  return (
    <View style={styles.wait}>
      <View
        style={styles.beat}
        accessible
        accessibilityLabel={sentences(
          title,
          what,
          parts,
          slow && fill(copy.wait.slowSpoken, { time: slow }),
          slow && copy.wait.slowWhy,
        )}
        accessibilityState={{ busy: true }}
      >
        {beat === "passkey" ? (
          <Disc icon="key" size={size.waitMark} />
        ) : (
          <GradientSpinner size={size.waitMark} />
        )}
        <Text variant="heading" align="center">
          {title}
        </Text>
        <View style={styles.what}>
          <Text variant="caption" tone="secondary" align="center">
            {what}
          </Text>
          {parts && (
            <Text variant="caption" tone="secondary" align="center">
              {parts}
            </Text>
          )}
        </View>
        {slow && (
          <View style={styles.slow}>
            <View style={styles.slowHead}>
              <Icon name="hourglass" size={size.noteIcon} color={color.textSecondary} />
              <Text variant="captionMed" tone="secondary">
                {fill(copy.wait.slow, { time: slow })}
              </Text>
            </View>
            <Text variant="caption" tone="secondary" align="center">
              {copy.wait.slowWhy}
            </Text>
          </View>
        )}
      </View>
      {simulated && <NoteLine icon="info" label={copy.demo.passkey.line} tile />}
      {paused && <NoteLine icon="info" label={paymentCopy.paused} />}
    </View>
  )
}

/**
 * The last payment failed while this one waited for it. The payment notice keeps that failure, and
 * this payment goes only if the person sends it anyway.
 */
export function Held({
  what,
  onSend,
  onCancel,
}: {
  what: string
  onSend(): void
  onCancel(): void
}) {
  const styles = useStyles()
  const { title, send, cancel } = copy.wait.held
  // VoiceOver's focus was on the sheet's wait, which is gone.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(title)
  }, [title])
  useEffect(() => {
    haptic("failure")
  }, [])
  return (
    <View style={styles.wait}>
      <View style={styles.beat} accessible accessibilityLabel={sentences(title, what)}>
        <Disc icon="alert" tone="bad" size={size.waitMark} />
        <Text variant="heading" align="center">
          {title}
        </Text>
        <Text variant="caption" tone="secondary" align="center">
          {what}
        </Text>
      </View>
      <View style={styles.submit}>
        <Button title={send} onPress={onSend} />
        <Button buttonStyle="secondary" title={cancel} onPress={onCancel} />
      </View>
    </View>
  )
}

/**
 * A paylink, to share or copy, which Activity also lists. It shows once the passkey has answered,
 * and says it can be claimed once the network confirms it until its transaction is in a block.
 */
function Ready({
  amount,
  url,
  demo,
  standing,
  paused,
}: {
  amount: string
  url: string
  /** A demo paylink, which opens nothing. */
  demo: boolean
  /**
   * Pending until the network confirms it, so it can't be claimed yet. Unknown while the page that
   * loaded after the last one went away has not said where it stands.
   */
  standing: Exclude<LinkStanding["kind"], "unsent">
  /** The phone ended the app's background time while the paylink still proved or sent. */
  paused: boolean
}) {
  const styles = useStyles()
  const { copied, copyText } = useCopy()
  const unknown = standing === "unknown"
  const title = unknown ? copy.ready.unknown.title : copy.ready.title
  const lead = fill(copy.ready.lead, { amount })
  const shown = url.replace(/^https?:\/\//, "")
  const line = demo
    ? copy.demo.ready.note
    : { pending: copy.ready.pending, confirmed: copy.ready.note, unknown: copy.ready.unknown.line }[
        standing
      ]
  // Said again as it changes, such as when the network confirms it.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(sentences(title, lead, line))
  }, [title, lead, line])
  // Once, as the link shows: not again when the network confirms it, nor while nobody can say it went.
  const felt = useRef(false)
  useEffect(() => {
    if (unknown || felt.current) return
    felt.current = true
    haptic("success")
  }, [unknown])
  const onShare = async () => {
    try {
      const message = fill(demo ? copy.demo.ready.shareText : copy.ready.shareText, { amount })
      await Share.share(shareContent(message, url, Platform.OS))
    } catch {
      // The share sheet could not open: Copy paylink still works.
    }
  }
  return (
    <>
      <SheetHead title={title} subtitle={lead} />
      <View style={styles.qr}>
        <Qr value={url} size={size.paylinkQr} label={copy.ready.code} />
      </View>
      <Text
        variant="bodyMed"
        selectable
        numberOfLines={1}
        ellipsizeMode="middle"
        style={styles.link}
      >
        {shown}
      </Text>
      <View style={styles.buttons}>
        <View style={styles.half}>
          <Button buttonStyle="secondary" title={copy.ready.share} onPress={() => void onShare()} />
        </View>
        <View style={styles.half}>
          <Button
            icon={copied ? "check" : "copy"}
            title={copied ? copy.ready.copied : copy.ready.copy}
            onPress={() => void copyText("link", url)}
          />
        </View>
      </View>
      <Text variant="fine" tone="secondary" align="center">
        {line}
      </Text>
      {paused && <NoteLine icon="info" label={paymentCopy.paused} />}
    </>
  )
}

const useStyles = themedStyles(({ color }) => ({
  wait: { gap: space[24], paddingBottom: space[8] },
  beat: { alignItems: "center", gap: space[10], paddingTop: space[16] },
  what: { alignItems: "center", gap: space[2] },
  slow: { alignItems: "center", gap: space[2] },
  slowHead: { flexDirection: "row", alignItems: "center", gap: space[6] },
  submit: { gap: space[12] },
  qr: {
    alignSelf: "center",
    padding: space[16],
    borderRadius: radius[16],
    backgroundColor: color.white,
  },
  link: {
    paddingVertical: space[12],
    paddingHorizontal: space[20],
    borderRadius: radius.full,
    overflow: "hidden",
    backgroundColor: color.tile,
  },
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
}))
