import type {
  EngineAccount,
  EngineFailure,
  PaymentRunningStep,
} from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { useEffect, useRef, useState } from "react"
import { AccessibilityInfo, Alert, Share, View } from "react-native"
import {
  AmountField,
  Button,
  Disc,
  Field,
  GradientSpinner,
  Icon,
  NoteLine,
  Qr,
  radius,
  Sheet,
  SheetHead,
  size,
  space,
  Text,
  themedStyles,
  usePalette,
} from "@obsidion/mobile-ds"
import { dollars, maxAmount } from "../../logic/amount/amount"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill, sentences } from "../../logic/fill/fill"
import {
  afterPay,
  amountProblem,
  amountText,
  checkAmount,
  payRequest,
  shownAmount,
  type PayOutcome,
  type TagCheck,
} from "../../logic/pay/pay"
import {
  onWallet,
  paymentSince,
  payWaitsFor,
  sheetBeat,
  slowFor,
} from "../../logic/payment/payment"
import { copy as paymentCopy } from "../../logic/payment/payment.copy"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./PaySheet.copy"

/** Where a payment goes: the account of a tag the search found, or a paylink. */
export type PayTo = { kind: "tag"; tag: string } | { kind: "link" }

interface Props {
  engine: EngineClient
  to: PayTo
  /** The signed-in account, or the last one the page reported once it holds none. */
  account: EngineAccount
  /** The page holds no account any more: iOS ended its process. */
  signedOut: boolean
  /** The balance shows as dots, as the wallet page's eye hides it. */
  hidden: boolean
  /** The phone ended the app's background time while the payment ran. */
  paused: boolean
  onClose(): void
  /**
   * Wallet carries a send from the passkey's answer on, so the sheet closes. Its request goes on
   * without the sheet.
   */
  onWallet(): void
}

const IDLE: TagCheck = { status: "idle" }

/**
 * The pay sheet: the amount, then the wait until the passkey answers, after which a send finishes
 * on Wallet. A paylink's sheet waits until the node has it, and shows the link.
 */
export function PaySheet({
  engine,
  to,
  account,
  signedOut,
  hidden,
  paused,
  onClose,
  onWallet: toWallet,
}: Props) {
  const styles = useStyles()
  /** When the person confirmed, while the page pays. */
  const [tappedAt, setTappedAt] = useState<number>()
  const working = tappedAt !== undefined
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  const [failure, setFailure] = useState<EngineFailure>()
  const [outcome, setOutcome] = useState<PayOutcome>()
  const [kept, setKept] = useState(false)
  // A send's reply can come after the sheet closed, which is no time to set its state.
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // A form has nothing to send from. An outcome stays: its link exists nowhere else.
  useEffect(() => {
    if (signedOut && !outcome && !working) onClose()
  }, [signedOut, outcome, working, onClose])

  const { balance } = account
  const toTag = to.kind === "tag"
  const tag: TagCheck = toTag ? { status: "payable", tag: to.tag, typed: to.tag } : IDLE
  const request = payRequest(
    "send",
    { amount, note, target: to.kind, tag: toTag ? to.tag : "" },
    tag,
    balance,
  )
  const figure = shownAmount(amount)
  const waitsFor = payWaitsFor(account.payment)
  const ours = tappedAt === undefined ? undefined : paymentSince(account.payment, tappedAt)
  const carried = toTag && !!ours && onWallet(ours)
  useEffect(() => {
    if (carried) toWallet()
  }, [carried, toWallet])

  const onConfirm = async () => {
    if (!request) return
    setTappedAt(Date.now())
    setFailure(undefined)
    // Only a payment may ask the passkey, and only from this tap.
    const reply =
      request.method === "createRequestLink"
        ? await engine.request(request.method, request.params)
        : await engine.requestSigned(request.method, request.params)
    if (!mounted.current) return
    const next = afterPay(request, reply)
    if (next.outcome?.kind === "sent") return toWallet()
    setFailure(next.failure)
    setOutcome(next.outcome)
    setTappedAt(undefined)
  }

  if (outcome?.kind === "link") {
    return (
      <Sheet onClose={kept ? onClose : undefined}>
        <Ready
          amount={figure}
          url={outcome.url}
          kept={kept}
          onKept={() => setKept(true)}
          onClose={onClose}
        />
      </Sheet>
    )
  }

  const title = toTag ? fill(copy.tag.title, { tag: to.tag }) : copy.link.title
  const subtitle = toTag ? fill(copy.tag.subtitle, { tag: to.tag }) : copy.link.subtitle

  if (tappedAt !== undefined) {
    return (
      <Sheet>
        <Wait
          beat={sheetBeat(ours)}
          since={ours?.since ?? tappedAt}
          what={
            toTag
              ? fill(paymentCopy.sending, { amount: figure, tag: `@${to.tag}` })
              : fill(copy.wait.creating, { amount: figure })
          }
          finishesOnWallet={toTag}
          paused={paused}
        />
      </Sheet>
    )
  }

  const problem = amountProblem(amount)
  const error =
    checkAmount(amount, balance) === "over"
      ? copy.overspent
      : problem && copy.amountProblem[problem]
  return (
    <Sheet onClose={onClose}>
      <SheetHead title={title} subtitle={subtitle} onClose={onClose} />
      <AmountField
        label={copy.amount}
        value={amount}
        onChangeText={(text) => setAmount(amountText(text))}
        autoFocus
        note={fill(copy.balance, {
          amount: hidden ? copy.hidden : balance ? dollars(balance.atomic, balance.decimals) : "…",
        })}
        noteLabel={hidden ? fill(copy.balance, { amount: copy.hiddenSpoken }) : undefined}
        action={
          balance && {
            label: copy.max,
            onPress: () => setAmount(maxAmount(balance.atomic, balance.decimals)),
          }
        }
        error={error}
      />
      <Field
        pill
        label={copy.note}
        placeholder={copy.notePlaceholder}
        value={note}
        onChangeText={setNote}
        autoCorrect
      />
      {failure && <FailureMessage failure={failure} />}
      {waitsFor && <NoteLine icon="clock-outline" label={waitsFor} />}
      <View style={styles.submit}>
        <Button
          title={
            !balance
              ? copy.checking
              : toTag
              ? request
                ? fill(copy.tag.submitAmount, { amount: figure })
                : copy.tag.submit
              : copy.link.submit
          }
          isDisabled={!request || !!waitsFor}
          onPress={() => void onConfirm()}
        />
        {!toTag && (
          <Text variant="fine" tone="secondary" align="center">
            {copy.link.note}
          </Text>
        )}
      </View>
    </Sheet>
  )
}

/**
 * The wait from the tap: the beat, and whom the payment pays. A send's sheet holds Preparing and the
 * passkey; a paylink's every beat until the node has it.
 */
function Wait({
  beat,
  since,
  what,
  finishesOnWallet,
  paused,
}: {
  beat: PaymentRunningStep
  /** When the beat began. */
  since: number
  what: string
  finishesOnWallet: boolean
  paused: boolean
}) {
  const styles = useStyles()
  const { color } = usePalette()
  const title = copy.wait.beat[beat]
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (beat !== "preparing") return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [beat])
  const slow = slowFor(beat, since, now)
  // VoiceOver's focus was on the sheet's button, which is gone: it hears when the passkey asks.
  useEffect(() => {
    if (beat === "passkey") AccessibilityInfo.announceForAccessibility(title)
  }, [beat, title])
  return (
    <View style={styles.wait}>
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
      {finishesOnWallet && <NoteLine icon="info" label={copy.wait.finishes} />}
      {paused && <NoteLine icon="info" label={paymentCopy.paused} />}
    </View>
  )
}

/** A paylink the node took, to share before leaving: the app shows it nowhere else. */
function Ready({
  amount,
  url,
  kept,
  onKept,
  onClose,
}: {
  amount: string
  url: string
  kept: boolean
  onKept(): void
  onClose(): void
}) {
  const styles = useStyles()
  const [copied, setCopied] = useState(false)
  const lead = fill(copy.ready.lead, { amount })
  const shown = url.replace(/^https?:\/\//, "")
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${copy.ready.title}. ${lead}`)
  }, [lead])
  const onShare = async () => {
    try {
      const { action } = await Share.share({
        message: fill(copy.ready.shareText, { amount }),
        url,
      })
      if (action === Share.sharedAction) onKept()
    } catch {
      // The sheet could not open: Copy paylink still keeps it.
    }
  }
  const onCopy = async () => {
    await Clipboard.setStringAsync(url)
    onKept()
    setCopied(true)
  }
  const onLeave = () => {
    if (kept) return onClose()
    const { title, body, stay, leave } = copy.ready.leave
    Alert.alert(title, body, [
      { text: stay, style: "cancel" },
      { text: leave, style: "destructive", onPress: onClose },
    ])
  }
  return (
    <>
      <SheetHead title={copy.ready.title} subtitle={lead} onClose={onLeave} />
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
        {copy.ready.note}
      </Text>
    </>
  )
}

const useStyles = themedStyles(({ color }) => ({
  wait: { gap: space[24], paddingBottom: space[8] },
  beat: { alignItems: "center", gap: space[10], paddingTop: space[16] },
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
