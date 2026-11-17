import type { EngineAccount, EngineFailure } from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { useEffect, useState } from "react"
import { AccessibilityInfo, Alert, Share, StyleSheet, View } from "react-native"
import {
  Announced,
  Button,
  DetailRows,
  Disc,
  Field,
  GradientSpinner,
  Sheet,
  SheetHead,
  size,
  space,
  Text,
  TextButton,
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
import { useVoucherAvailable } from "./useVoucherAvailable"

/** Where a payment goes: the account of a tag the search found, or a paylink. */
export type PayTo = { kind: "tag"; tag: string } | { kind: "link" }

type Step = "amount" | "review" | "working"

interface Props {
  engine: EngineClient
  to: PayTo
  /** The signed-in account, or the last one the page reported once it holds none. */
  account: EngineAccount
  /** The page holds no account any more: iOS ended its process. */
  signedOut: boolean
  /** Network fees are above what the ClaimFPC sponsors, so it would refuse the payment. */
  feesAboveCap: boolean
  onClose(): void
}

const IDLE: TagCheck = { status: "idle" }

/** The web wallet's pay sheet: amount, review, the passkey, and what the payment made. */
export function PaySheet({ engine, to, account, signedOut, feesAboveCap, onClose }: Props) {
  const [step, setStep] = useState<Step>("amount")
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  const [failure, setFailure] = useState<EngineFailure>()
  const [outcome, setOutcome] = useState<PayOutcome>()
  const working = step === "working"

  // A form has nothing to send from. An outcome stays: its link exists nowhere else.
  useEffect(() => {
    if (signedOut && !outcome && !working) onClose()
  }, [signedOut, outcome, working, onClose])

  const balance = spendable(account.balance)
  const toTag = to.kind === "tag"
  const words = toTag ? copy.tag : copy.link
  const tag: TagCheck = toTag ? { status: "payable", tag: to.tag, typed: to.tag } : IDLE
  const request = payRequest(
    "send",
    { amount, note, target: to.kind, tag: toTag ? to.tag : "" },
    tag,
    balance,
    feesAboveCap,
  )
  const figure = shownAmount(amount)
  // Read on the review, so its row promises exactly what the create will do.
  const voucher = useVoucherAvailable(engine, !toTag && step === "review")
  const confirmed = confirmRequest(request, voucher)

  const onConfirm = async (request: NonNullable<typeof confirmed>) => {
    setStep("working")
    setFailure(undefined)
    // Only a payment may ask the passkey, and only from this tap.
    const reply =
      request.method === "createRequestLink"
        ? await engine.request(request.method, request.params)
        : await engine.requestSigned(request.method, request.params)
    const next = afterPay(request, reply)
    setFailure(next.failure)
    setOutcome(next.outcome)
    setStep("review")
  }

  if (outcome) {
    return outcome.kind === "sent" ? (
      <Sent amount={figure} tag={outcome.tag} onClose={onClose} />
    ) : (
      <Ready amount={figure} url={outcome.url} onClose={onClose} />
    )
  }

  const mark = toTag ? <Disc letter={to.tag[0]} tone="avatar" /> : <Disc icon="link" />
  const subtitle = toTag ? fill(copy.tag.subtitle, { tag: to.tag }) : undefined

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

  if (step === "review") {
    const rows: [string, string][] = toTag
      ? [
          [copy.rows.type, copy.send],
          [copy.rows.amount, figure],
        ]
      : [
          [copy.rows.amount, figure],
          [copy.rows.fee, copy.free],
          [copy.rows.expiry, copy.expiry],
        ]
    if (note.trim()) rows.push([copy.rows.note, note.trim()])
    if (!toTag && account.tag) rows.push([copy.rows.from, `@${account.tag}`])
    if (!toTag) {
      const { checking, anyone, account: needsAccount } = copy.recipient
      rows.push([
        copy.rows.recipient,
        voucher === undefined ? checking : voucher ? anyone : needsAccount,
      ])
    }
    // The balance can drop under the amount while the review is open.
    const over = checkAmount(amount, balance) === "over"
    return (
      <Sheet onClose={onClose}>
        <SheetHead
          title={words.title}
          subtitle={subtitle}
          mark={mark}
          onBack={() => {
            setFailure(undefined)
            setStep("amount")
          }}
          onClose={onClose}
        />
        <DetailRows rows={rows} />
        {over && (
          <Announced variant="caption" tone="bad">
            {copy.overspent}
          </Announced>
        )}
        {feesAboveCap && (
          <Announced variant="caption" tone="bad">
            {copy.feesAboveCap}
          </Announced>
        )}
        {failure && <FailureMessage failure={failure} />}
        <Button
          title={words.confirm}
          isDisabled={!confirmed}
          onPress={() => confirmed && void onConfirm(confirmed)}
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
      <SheetHead title={words.title} subtitle={subtitle} mark={mark} onClose={onClose} />
      <Field
        label={copy.amount}
        aside={
          <Text variant="caption" tone="secondary">
            {copy.available}{" "}
            <Text variant="captionBold">
              {balance ? dollars(balance.atomic, balance.decimals) : "…"}
            </Text>
          </Text>
        }
        value={amount}
        onChangeText={(text) => setAmount(amountText(text))}
        placeholder="$0.00"
        keyboardType="decimal-pad"
        autoFocus
        error={error}
        trailing={
          balance && (
            <TextButton
              label={copy.max}
              onPress={() => setAmount(maxAmount(balance.atomic, balance.decimals))}
            />
          )
        }
      />
      <Field
        label={copy.note}
        placeholder={copy.notePlaceholder}
        value={note}
        onChangeText={setNote}
        autoCorrect
      />
      {!toTag && <DetailRows rows={[[copy.rows.fee, copy.free]]} />}
      {feesAboveCap && (
        <Announced variant="caption" tone="bad">
          {copy.feesAboveCap}
        </Announced>
      )}
      <Button
        title={balance ? words.submit : copy.checking}
        isDisabled={!request}
        onPress={() => setStep("review")}
      />
    </Sheet>
  )
}

/** A send the node took. */
function Sent({ amount, tag, onClose }: { amount: string; tag: string; onClose(): void }) {
  const lead = fill(copy.sent.lead, { tag: `@${tag}` })
  // VoiceOver's focus was on the sheet's button, which is gone.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${copy.sent.title}. ${amount}. ${lead}`)
  }, [amount, lead])
  return (
    <Sheet onClose={onClose}>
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
    </Sheet>
  )
}

/** A paylink the node took, to share before leaving: the app shows it nowhere else. */
function Ready({ amount, url, onClose }: { amount: string; url: string; onClose(): void }) {
  const [kept, setKept] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${copy.ready.title}. ${copy.ready.keep}`)
  }, [])
  const onShare = async () => {
    try {
      const { action } = await Share.share({
        message: fill(copy.ready.shareText, { amount }),
        url,
      })
      if (action === Share.sharedAction) setKept(true)
    } catch {
      // The sheet could not open: Copy paylink still keeps it.
    }
  }
  const onCopy = async () => {
    await Clipboard.setStringAsync(url)
    setKept(true)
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
    <Sheet onClose={onLeave}>
      <SheetHead
        title={copy.ready.title}
        mark={<Disc icon="check" size={size.resultMark} />}
        onClose={onLeave}
      />
      <View style={styles.result}>
        <Text variant="amount">{amount}</Text>
        <Text tone="secondary" align="center">
          {copy.ready.keep}
        </Text>
        <Text variant="caption" tone="muted" align="center" selectable numberOfLines={2}>
          {url}
        </Text>
      </View>
      <View style={styles.buttons}>
        <View style={styles.half}>
          <Button
            buttonStyle="secondary"
            icon="share-forward"
            title={copy.ready.share}
            onPress={() => void onShare()}
          />
        </View>
        <View style={styles.half}>
          <Button
            icon={copied ? "check" : "copy"}
            title={copied ? copy.ready.copied : copy.ready.copy}
            onPress={() => void onCopy()}
          />
        </View>
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  working: { alignItems: "center", gap: space[16], paddingBottom: space[8] },
  warn: { marginTop: space[40] },
  result: { alignItems: "center", gap: space[8] },
  resultTitle: { marginTop: space[8] },
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
})
