import type { EngineFailure, WithdrawNetwork } from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { AccessibilityInfo, AppState, Share, View } from "react-native"
import {
  Button,
  Disc,
  GradientSpinner,
  haptic,
  Icon,
  NoteLine,
  Pill,
  Qr,
  radius,
  RoundButton,
  Sheet,
  SheetHead,
  size,
  space,
  StatusBadge,
  Text,
  themedStyles,
  usePalette,
} from "@obsidion/mobile-ds"
import { copy as activityCopy } from "../../logic/activity/activity.copy"
import { coinAmount, dollars, feeDollars, maxAmount } from "../../logic/amount/amount"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { fill, sentences } from "../../logic/fill/fill"
import {
  afterPay,
  checkAmount,
  payRequest,
  pricedAmount,
  shownAmount,
  type PayOutcome,
  type PayRequest,
  type TagCheck,
} from "../../logic/pay/pay"
import {
  holdsNext,
  linkConfirmation,
  payeeOf,
  paymentSince,
  queuePayment,
  shownLink,
  sheetBeat,
  slowFor,
  spendable,
  type QueuedPayment,
  type SheetBeat,
} from "../../logic/payment/payment"
import type { Sends } from "../../logic/payment/sends"
import { copy as paymentCopy } from "../../logic/payment/payment.copy"
import { useWithdrawQuote } from "../../hooks/useWithdrawQuote"
import { networkName } from "../WithdrawScreen/WithdrawScreen"
import { shortAddress, l1WalletAt } from "../../logic/withdraw/withdraw"
import type { Reports } from "../../logic/report/report"
import { AmountForm } from "../AmountForm/AmountForm"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy as noticeCopy } from "../PaymentNotice/PaymentNotice.copy"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy } from "./PaySheet.copy"

/**
 * Where a payment goes: the account of a tag the search found or a contact's, with the request a
 * send to them pays, an Ethereum address, or a paylink.
 */
export type PayTo = (
  | { kind: "tag"; tag: string; request?: PaidRequest }
  /** `network` is another chain the funds land on; undefined is Ethereum. */
  | { kind: "address"; address: string; network?: WithdrawNetwork; someoneElse?: boolean }
  | { kind: "link" }
) & {
  /**
   * What the sheet opens with: the dollars of a send typed into the search, or of the payment Try
   * again repeats.
   */
  amount?: string
}

/** A contact's request, which the sheet opens with. */
export interface PaidRequest {
  id: string
  amount: string
  note?: string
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
}

const IDLE: TagCheck = { status: "idle" }

/** A request's amount is what paying it sends, as on the web; one that names none is typed. */
const fixedAmount = (to: PayTo) => {
  const asked = to.kind === "tag" ? to.request : undefined
  return asked && Number(asked.amount) > 0 ? asked.amount : undefined
}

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
  const requestId = to.kind === "tag" ? to.request?.id : undefined
  const request = payRequest(
    "send",
    { ...form, target: to.kind, tag, ...(requestId && { requestId }) },
    to.kind === "tag" ? { status: "payable", tag, typed: tag } : IDLE,
    spendable(balance, engine.payment.get()),
  )
  void engine.request("prepareSend", request?.method === "send" ? { send: request.params } : {})
}

/**
 * The pay sheet: the amount, then the wait, first for the last payment to land when it has not, then
 * until the passkey answers, after which Wallet carries a send. A paylink's sheet shows its link
 * from then, as the web wallet's does, pending until its transaction is in a block.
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
}: Props) {
  const styles = useStyles()
  const demo = !!engine.demo
  const payment = useSyncExternalStore(engine.payment.subscribe, engine.payment.get)
  /** When the person confirmed, while the page holds the payment until the last one lands. */
  const [waitingSince, setWaitingSince] = useState<number>()
  const queue = useRef<QueuedPayment>(undefined)
  /** The page keeps the queued payment, so a restart that drops it can say so. */
  const kept = useRef(false)
  /** The last payment failed while this one waited, so it goes only if the person says so. */
  const [held, setHeld] = useState(false)
  /**
   * When the sheet asked the page for the payment, while the page pays. The sheet keeps its own: a
   * sheet that mounts again, after the claim sheet showed in its place, asks for nothing yet.
   */
  const [askedAt, setAskedAt] = useState<number>()
  /** The page replied, so the sheet waits no longer: it follows the payment, or shows the form. */
  const [replied, setReplied] = useState(false)
  const working = askedAt !== undefined && !replied
  /** The sheet's latest ask, so a reply to an earlier one changes nothing. */
  const attempt = useRef(0)
  const asked = to.kind === "tag" ? to.request : undefined
  const fixed = fixedAmount(to)
  const opening = openingForm(to)
  const [amount, setAmount] = useState(opening.amount)
  const [note, setNote] = useState(opening.note)
  const [failure, setFailure] = useState<EngineFailure>()
  const [outcome, setOutcome] = useState<PayOutcome>()
  /** The link this ask showed, kept should iOS end the page, which empties its Stores. */
  const [shown, setShown] = useState<string>()
  // A send's reply can come after the sheet closed, which is no time to set its state. A payment
  // still waiting for the last one never goes.
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      queue.current?.cancel()
    }
  }, [])
  // The passkey asks only while the app is in front.
  const [inFront, setInFront] = useState(AppState.currentState === "active")
  useEffect(() => {
    const listener = AppState.addEventListener("change", (next) => setInFront(next === "active"))
    return () => listener.remove()
  }, [])

  // A payment confirmed now goes after the last one, out of what that one leaves.
  const balance = spendable(account.balance, payment)
  const toTag = to.kind === "tag"
  const address = to.kind === "address" ? to.address : undefined
  const tag: TagCheck = toTag ? { status: "payable", tag: to.tag, typed: to.tag } : IDLE
  const network = to.kind === "address" ? to.network : undefined
  // Another chain's quote is for an amount.
  const typed = network ? pricedAmount(amount) : undefined
  const quoted = useWithdrawQuote(
    engine,
    address ? { address, chainId: network?.chainId, ...(typed && { amount: typed }) } : undefined,
  )
  const quote = quoted.quote?.valid ? quoted.quote : undefined
  const fee = quote?.fee
  const feeText = fee && balance ? feeDollars(fee, balance.decimals) : undefined
  const lands = quote?.lands
  const minimum = quote?.minimum
  const request = payRequest(
    "send",
    {
      amount,
      note,
      target: to.kind,
      tag: toTag ? to.tag : "",
      ...(asked && { requestId: asked.id }),
      ...(address && { address }),
      ...(fee && { fee }),
      ...(network && { chainId: network.chainId, ...(lands && { lands: lands.atomic }) }),
      ...(to.kind === "address" && to.someoneElse && { someoneElse: true }),
    },
    tag,
    balance,
  )
  // Each edit tells the page the send it makes: the page runs it up to its passkey once the form
  // holds still, so the confirm starts there.
  const edit = (next: { amount: string; note: string }) => {
    setAmount(next.amount)
    setNote(next.note)
    draftSend(engine, to, next, account.balance)
  }
  const figure = shownAmount(amount)
  const ours = askedAt === undefined ? undefined : paymentSince(payment, askedAt)
  // The page names a paylink's link before the passkey asks, and its reply comes once it is in a block.
  const early = shownLink(ours)
  useEffect(() => {
    if (early) setShown(early)
  }, [early])
  const link = outcome?.kind === "link" ? outcome.url : early ?? shown
  // A form has nothing to send from. A link stays, since the person may have shared it already.
  useEffect(() => {
    if (signedOut && !outcome && !working && !link) onClose()
  }, [signedOut, outcome, working, link, onClose])

  const send = async (confirmed: PayRequest) => {
    // The page takes the queued payment out once it hears the request.
    kept.current = false
    const mine = ++attempt.current
    setWaitingSince(undefined)
    setReplied(false)
    setShown(undefined)
    setAskedAt(
      confirmed.method === "send" || confirmed.method === "withdraw"
        ? sends.ask(confirmed.method)
        : Date.now(),
    )
    // Only a payment may ask the passkey, and only one the person confirmed.
    const reply =
      confirmed.method === "createRequestLink"
        ? await engine.request(confirmed.method, confirmed.params)
        : await engine.requestSigned(confirmed.method, confirmed.params)
    if (!mounted.current || attempt.current !== mine) return
    const next = afterPay(confirmed, reply)
    if (next.outcome?.kind === "sent") return sends.carry()
    // The bridge's new price, for the next confirm to carry.
    if (next.failure?.code === "withdraw.bridgeRepriced") quoted.retry()
    setFailure(next.failure)
    setOutcome(next.outcome)
    // A paylink's sheet follows its payment on to the block, or to its failure once the link showed.
    setReplied(true)
  }
  // The paylink didn't go through after its link showed: the form again, with its amount and note.
  const retry = () => {
    attempt.current++
    setOutcome(undefined)
    setFailure(undefined)
    setShown(undefined)
    setAskedAt(undefined)
    setReplied(false)
  }
  // The page takes no payment until the last one has landed, so the sheet asks for this one then.
  const onConfirm = () => {
    if (!request) return
    // Once a sheet that mounted again confirms, the earlier sheet's send no longer closes it.
    sends.clear()
    setFailure(undefined)
    setHeld(false)
    setWaitingSince(Date.now())
    queue.current = queuePayment(() => void send(request))
    queue.current.hear(payment, inFront)
    if (!holdsNext(payment) || request.method === "createRequestLink") return
    kept.current = true
    const { amount } = request.params
    const tag = "tag" in request.params ? request.params.tag : undefined
    const requestId = "requestId" in request.params ? request.params.requestId : undefined
    void engine.request("queueAction", {
      action: "hold",
      kind: request.method,
      amount,
      ...(tag && { tag }),
      ...(requestId && { requestId }),
      ...(address && { address }),
      ...("chainId" in request.params && { chainId: request.params.chainId }),
      ...("someoneElse" in request.params && { someoneElse: request.params.someoneElse }),
    })
  }
  useEffect(() => {
    if (queue.current?.hear(payment, inFront)) setHeld(true)
  }, [payment, inFront])
  const sendAnyway = () => {
    queue.current?.sendAnyway()
    setHeld(false)
    queue.current?.hear(payment, inFront)
  }
  // An X tapped in the frame the payment went finds it gone, and the passkey needs the sheet.
  const cancel = () => {
    if (!(queue.current?.cancel() ?? true)) return
    if (kept.current) void engine.request("queueAction", { action: "forget" })
    kept.current = false
    onClose()
  }

  if (link) {
    const confirmation = linkConfirmation(ours)
    // A failed reply after the link showed: the page failed it, or iOS ended the page.
    if (confirmation === "failed" || failure) {
      return (
        <Sheet onClose={onClose}>
          <Unsent
            failure={ours?.step === "failed" ? ours.failure : failure}
            reports={engine.reports}
            onRetry={retry}
            onClose={onClose}
          />
        </Sheet>
      )
    }
    return (
      <Sheet onClose={onClose}>
        <Ready
          amount={figure}
          url={link}
          demo={demo}
          pending={confirmation === "pending"}
          paused={paused}
          onClose={onClose}
        />
      </Sheet>
    )
  }

  const payee = payeeOf({ tag: toTag ? to.tag : undefined, address }, account.contacts?.l1Wallets)
  const { title, subtitle } =
    to.kind === "tag"
      ? {
          title: fill(copy.tag.title, { tag: to.tag }),
          subtitle: fill(copy.tag.subtitle, { tag: to.tag }),
        }
      : to.kind === "address"
      ? {
          title: fill(copy.address.title, { address: payee ?? "" }),
          // A named wallet still shows where the funds go.
          subtitle: l1WalletAt(account.contacts?.l1Wallets, to.address)?.name
            ? shortAddress(to.address)
            : fill(copy.address.subtitle, { network: networkName(network) }),
        }
      : copy.link
  const what = payee
    ? fill(paymentCopy.sending, { amount: figure, tag: payee })
    : fill(paymentCopy.creating, { amount: figure })
  if (waitingSince !== undefined) {
    return (
      <Sheet onClose={cancel}>
        {held ? (
          <Held what={what} onSend={sendAnyway} onCancel={cancel} />
        ) : (
          <Wait
            beat="landing"
            since={waitingSince}
            what={what}
            paused={false}
            demo={demo}
            onClose={cancel}
          />
        )}
      </Sheet>
    )
  }
  if (working) {
    return (
      <Sheet>
        <Wait
          beat={sheetBeat(ours)}
          since={ours?.since ?? askedAt}
          what={what}
          paused={paused}
          demo={demo}
        />
      </Sheet>
    )
  }

  // A withdrawal pays only above its fee, which comes out of the amount.
  const belowFee = !!fee && !!balance && checkAmount(amount, { ...balance, atomic: fee }) === "ok"
  return (
    <Sheet onClose={onClose}>
      <AmountForm
        title={title}
        subtitle={subtitle}
        mark={demo && <Pill label={copy.demo.pill} />}
        onClose={onClose}
        amount={amount}
        onAmount={(next) => edit({ amount: next, note })}
        editable={fixed === undefined}
        available={{
          text: fill(copy.available, {
            amount: hidden
              ? copy.hidden
              : balance
              ? dollars(balance.atomic, balance.decimals)
              : "…",
          }),
          label: hidden ? fill(copy.available, { amount: copy.hiddenSpoken }) : undefined,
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
          checkAmount(amount, balance) === "over"
            ? copy.overspent
            : belowFee && feeText
            ? fill(copy.address.belowFee, { fee: feeText })
            : minimum && balance
            ? fill(copy.address.minimum, { amount: feeDollars(minimum, balance.decimals) })
            : undefined
        }
        message={
          address ? undefined : { value: note, onChange: (text) => edit({ amount, note: text }) }
        }
        submit={
          !balance
            ? copy.checking
            : to.kind !== "link"
            ? request
              ? fill(copy.tag.submitAmount, { amount: figure })
              : copy.tag.submit
            : copy.link.submit
        }
        ready={!!request}
        onSubmit={onConfirm}
        footnote={
          demo
            ? copy.demo.note
            : network
            ? lands && feeText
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
                  coin: network.symbol,
                  network: network.name,
                  fee: "…",
                })
            : address
            ? fill(copy.address.note, { fee: feeText ?? "…" })
            : toTag
            ? undefined
            : copy.link.note
        }
      >
        {failure && <FailureMessage failure={failure} reports={engine.reports} />}
        {quoted.failure && (
          <FailureMessage
            failure={quoted.failure}
            reports={engine.reports}
            onRetry={quoted.retry}
          />
        )}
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
  paused,
  demo,
  onClose,
}: {
  beat: WaitBeat
  /** When the beat began. */
  since: number
  what: string
  paused: boolean
  /** The demo runs: its passkey step is simulated, and says so. */
  demo: boolean
  onClose?(): void
}) {
  const styles = useStyles()
  const { color } = usePalette()
  const simulated = demo && beat === "passkey"
  const title = simulated ? copy.demo.passkey.title : copy.wait.beat[beat]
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
      {onClose && (
        <View style={styles.close}>
          <RoundButton
            icon="close"
            iconSize={18}
            size={size.sheetButton}
            label={copy.wait.close}
            onPress={onClose}
            glass
          />
        </View>
      )}
      <View
        style={styles.beat}
        accessible
        accessibilityLabel={sentences(
          title,
          what,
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
        <Text variant="caption" tone="secondary" align="center">
          {what}
        </Text>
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
 * The last payment failed while this one waited for it. Wallet keeps that failure, and this payment
 * goes only if the person sends it anyway.
 */
function Held({ what, onSend, onCancel }: { what: string; onSend(): void; onCancel(): void }) {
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
      <View style={styles.close}>
        <RoundButton
          icon="close"
          iconSize={18}
          size={size.sheetButton}
          label={copy.wait.close}
          onPress={onCancel}
          glass
        />
      </View>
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
 * The paylink whose link showed, then didn't go through, in its proof, on its way or in its block:
 * it holds nothing, and the money stayed in the balance. Wallet's notice says the same once the
 * sheet closes.
 */
function Unsent({
  failure,
  reports,
  onRetry,
  onClose,
}: {
  failure?: EngineFailure
  reports: Reports
  onRetry(): void
  onClose(): void
}) {
  const styles = useStyles()
  const { failedLink: title, failedBody: body, tryAgain } = noticeCopy
  // VoiceOver's focus was on the link, which is gone.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(sentences(title, body))
  }, [title, body])
  useEffect(() => {
    haptic("failure")
  }, [])
  return (
    <View style={styles.wait}>
      <View style={styles.close}>
        <RoundButton
          icon="close"
          iconSize={18}
          size={size.sheetButton}
          label={copy.wait.close}
          onPress={onClose}
          glass
        />
      </View>
      <View style={styles.beat} accessible accessibilityLabel={sentences(title, body)}>
        <Disc icon="alert" tone="bad" size={size.waitMark} />
        <Text variant="heading" align="center">
          {title}
        </Text>
        <Text variant="caption" tone="secondary" align="center">
          {body}
        </Text>
      </View>
      {failure && (
        <View style={styles.report}>
          <ReportAction failure={failure} title={title} reports={reports} />
        </View>
      )}
      <View style={styles.submit}>
        <Button title={tryAgain} onPress={onRetry} />
      </View>
    </View>
  )
}

/**
 * A paylink, to share or copy, which Activity also lists. It shows once the passkey has answered
 * and reads Pending, as the web wallet's link sheet does, until its transaction is in a block.
 */
function Ready({
  amount,
  url,
  demo,
  pending,
  paused,
  onClose,
}: {
  amount: string
  url: string
  /** A demo paylink, which opens nothing. */
  demo: boolean
  /** The network has not confirmed it yet, so it can't be claimed yet. */
  pending: boolean
  /** The phone ended the app's background time while the paylink still proved or sent. */
  paused: boolean
  onClose(): void
}) {
  const styles = useStyles()
  const [copied, setCopied] = useState(false)
  const lead = fill(copy.ready.lead, { amount })
  const shown = url.replace(/^https?:\/\//, "")
  const line = demo ? copy.demo.ready.note : pending ? copy.ready.pending : copy.ready.note
  // Said again when the network confirms it, as the line under the buttons changes then.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${copy.ready.title}. ${lead} ${line}`)
  }, [lead, line])
  // Once, as the link shows: not again when the network confirms it.
  useEffect(() => {
    haptic("success")
  }, [])
  const onShare = async () => {
    try {
      await Share.share({
        message: fill(demo ? copy.demo.ready.shareText : copy.ready.shareText, { amount }),
        url,
      })
    } catch {
      // The share sheet could not open: Copy paylink still works.
    }
  }
  const onCopy = async () => {
    await Clipboard.setStringAsync(url)
    haptic("success")
    setCopied(true)
  }
  return (
    <>
      <SheetHead
        title={copy.ready.title}
        subtitle={lead}
        mark={pending && <StatusBadge label={activityCopy.status.pending} tone="pending" />}
        onClose={onClose}
      />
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
            onPress={() => void onCopy()}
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
  close: { alignItems: "flex-end" },
  beat: { alignItems: "center", gap: space[10], paddingTop: space[16] },
  report: { alignItems: "center" },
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
