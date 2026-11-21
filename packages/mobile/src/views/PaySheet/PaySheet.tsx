import type { EngineAccount, EngineFailure } from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { useEffect, useState } from "react"
import { AccessibilityInfo, Alert, Share, View } from "react-native"
import {
  AmountField,
  Announced,
  Button,
  Disc,
  Field,
  GradientSpinner,
  Qr,
  radius,
  Sheet,
  SheetHead,
  size,
  space,
  StableText,
  Text,
  themedStyles,
} from "@obsidion/mobile-ds"
import { dollars, maxAmount } from "../../logic/amount/amount"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import {
  afterPay,
  amountProblem,
  amountText,
  checkAmount,
  confirmRequest,
  payRequest,
  shownAmount,
  spendable,
  type PayOutcome,
  type TagCheck,
} from "../../logic/pay/pay"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./PaySheet.copy"
import { shownVariant, useVoucherAvailable } from "./useVoucherAvailable"

/** Where a payment goes: the account of a tag the search found, or a paylink. */
export type PayTo = { kind: "tag"; tag: string } | { kind: "link" }

interface Props {
  engine: EngineClient
  to: PayTo
  /** The signed-in account, or the last one the page reported once it holds none. */
  account: EngineAccount
  /** The page holds no account any more: iOS ended its process. */
  signedOut: boolean
  /** Network fees are above what the ClaimFPC sponsors, so it would refuse the payment. */
  feesAboveCap: boolean
  /** The balance shows as dots, as the wallet page's eye hides it. */
  hidden: boolean
  onClose(): void
}

const IDLE: TagCheck = { status: "idle" }

/** The pay sheet: the amount, the passkey, and what the payment made. */
export function PaySheet({ engine, to, account, signedOut, feesAboveCap, hidden, onClose }: Props) {
  const styles = useStyles()
  const [working, setWorking] = useState(false)
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  const [failure, setFailure] = useState<EngineFailure>()
  const [outcome, setOutcome] = useState<PayOutcome>()
  const [kept, setKept] = useState(false)

  // A form has nothing to send from. An outcome stays: its link exists nowhere else.
  useEffect(() => {
    if (signedOut && !outcome && !working) onClose()
  }, [signedOut, outcome, working, onClose])

  const balance = spendable(account.balance)
  const toTag = to.kind === "tag"
  const tag: TagCheck = toTag ? { status: "payable", tag: to.tag, typed: to.tag } : IDLE
  const request = payRequest(
    "send",
    { amount, note, target: to.kind, tag: toTag ? to.tag : "" },
    tag,
    balance,
    feesAboveCap,
  )
  const figure = shownAmount(amount)
  // Read as the link sheet opens, so its line promises exactly what the create will do.
  const voucher = useVoucherAvailable(engine, !toTag)
  const confirmed = confirmRequest(request, voucher)

  const onConfirm = async (request: NonNullable<typeof confirmed>) => {
    setWorking(true)
    setFailure(undefined)
    // Only a payment may ask the passkey, and only from this tap.
    const reply =
      request.method === "createRequestLink"
        ? await engine.request(request.method, request.params)
        : await engine.requestSigned(request.method, request.params)
    const next = afterPay(request, reply)
    setFailure(next.failure)
    setOutcome(next.outcome)
    setWorking(false)
  }

  if (outcome) {
    return outcome.kind === "sent" ? (
      <Sheet onClose={onClose}>
        <Sent amount={figure} tag={outcome.tag} onClose={onClose} />
      </Sheet>
    ) : (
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

  if (working) {
    return (
      <Sheet>
        <View
          style={styles.working}
          accessible
          accessibilityLabel={[copy.working.stage, copy.working.hint, ...copy.working.warn].join(
            " ",
          )}
        >
          <GradientSpinner />
          <Text>{copy.working.stage}</Text>
          <Text variant="caption" tone="secondary" align="center">
            {copy.working.hint}
          </Text>
          <Text variant="fine" tone="warn" align="center" style={styles.warn}>
            {copy.working.warn.join("\n")}
          </Text>
        </View>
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
      {feesAboveCap && (
        <Announced variant="caption" tone="bad">
          {copy.feesAboveCap}
        </Announced>
      )}
      {failure && <FailureMessage failure={failure} />}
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
          isDisabled={!confirmed}
          onPress={() => confirmed && void onConfirm(confirmed)}
        />
        {!toTag && (
          <>
            <StableText
              variant="fine"
              tone="secondary"
              align="center"
              variants={copy.link.recipient}
              shown={shownVariant(voucher)}
            />
            <Text variant="fine" tone="secondary" align="center">
              {copy.link.note}
            </Text>
          </>
        )}
      </View>
    </Sheet>
  )
}

/** A send the node took. */
function Sent({ amount, tag, onClose }: { amount: string; tag: string; onClose(): void }) {
  const styles = useStyles()
  const lead = fill(copy.sent.lead, { tag: `@${tag}` })
  // VoiceOver's focus was on the sheet's button, which is gone.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${copy.sent.title}. ${amount}. ${lead}`)
  }, [amount, lead])
  return (
    <>
      <View style={styles.result}>
        <Disc icon="check" size={size.resultMark} />
        <Text variant="title" style={styles.resultTitle} accessibilityRole="header">
          {copy.sent.title}
        </Text>
        <Text variant="amount">{amount}</Text>
        <Text tone="secondary" align="center">
          {lead}
        </Text>
      </View>
      <Button title={copy.done} onPress={onClose} />
    </>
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
  working: { alignItems: "center", gap: space[16], paddingBottom: space[8] },
  warn: { marginTop: space[40] },
  submit: { gap: space[12] },
  result: { alignItems: "center", gap: space[8] },
  resultTitle: { marginTop: space[8] },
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
