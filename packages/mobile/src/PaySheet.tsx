import type { EngineAccount, EngineFailure } from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { useEffect, useState } from "react"
import { AccessibilityInfo, Alert, Pressable, Share, StyleSheet, Text, View } from "react-native"
import { dollars, maxAmount } from "./amount"
import type { EngineClient } from "./engineClient"
import { fill } from "./fill"
import {
  afterPay,
  amountProblem,
  amountText,
  checkAmount,
  payRequest,
  shownAmount,
  type PayOutcome,
  type TagCheck,
} from "./pay"
import { copy } from "./PaySheet.copy"
import { color, space, type } from "./theme"
import {
  Announced,
  Button,
  DetailRows,
  Disc,
  Failure,
  Field,
  GradientSpinner,
  pressable,
  Sheet,
  SheetHead,
} from "./ui"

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
  onClose(): void
}

const IDLE: TagCheck = { status: "idle" }

/** The web wallet's pay sheet: amount, review, the passkey, and what the payment made. */
export function PaySheet({ engine, to, account, signedOut, onClose }: Props) {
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

  const { balance } = account
  const toTag = to.kind === "tag"
  const words = toTag ? copy.tag : copy.link
  const tag: TagCheck = toTag ? { status: "payable", tag: to.tag, typed: to.tag } : IDLE
  const request = payRequest(
    "send",
    { amount, note, target: to.kind, tag: toTag ? to.tag : "" },
    tag,
    balance,
  )
  const figure = shownAmount(amount)

  const onConfirm = async () => {
    if (!request) return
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
          <GradientSpinner size={32} />
          <Text style={styles.stage}>{copy.working.stage}</Text>
          <Text style={styles.hint}>{copy.working.hint}</Text>
          <Text style={styles.warn}>{copy.working.warn.join("\n")}</Text>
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
    if (!toTag) rows.push([copy.rows.recipient, copy.needsAccount])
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
        {over && <Announced style={styles.over}>{copy.overspent}</Announced>}
        {failure && <Failure failure={failure} />}
        <Button label={words.confirm} disabled={!request} onPress={() => void onConfirm()} />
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
          <Text style={styles.available}>
            {copy.available}{" "}
            <Text style={styles.availableFigure}>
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
            <Pressable
              accessibilityRole="button"
              hitSlop={space[8]}
              onPress={() => setAmount(maxAmount(balance.atomic, balance.decimals))}
              style={({ pressed }) => pressed && pressable.pressed}
            >
              <Text style={styles.max}>{copy.max}</Text>
            </Pressable>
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
      <Button
        label={balance ? words.submit : copy.checking}
        disabled={!request}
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
        <Disc icon="check" size={64} />
        <Text style={styles.resultTitle} accessibilityRole="header">
          {copy.sent.title}
        </Text>
        <Text style={styles.hero}>{amount}</Text>
        <Text style={styles.caption}>{lead}</Text>
      </View>
      <Button label={copy.done} onPress={onClose} />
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
        mark={<Disc icon="check" size={64} />}
        onClose={onLeave}
      />
      <View style={styles.result}>
        <Text style={styles.hero}>{amount}</Text>
        <Text style={styles.caption}>{copy.ready.keep}</Text>
        <Text style={styles.url} selectable numberOfLines={2}>
          {url}
        </Text>
      </View>
      <View style={styles.buttons}>
        <View style={styles.half}>
          <Button
            kind="secondary"
            icon="share-forward"
            label={copy.ready.share}
            onPress={() => void onShare()}
          />
        </View>
        <View style={styles.half}>
          <Button
            icon={copied ? "check" : "copy"}
            label={copied ? copy.ready.copied : copy.ready.copy}
            onPress={() => void onCopy()}
          />
        </View>
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  available: { ...type.caption, color: color.textSecondary },
  availableFigure: { fontFamily: type.bodyBold.fontFamily, color: color.textPrimary },
  max: { ...type.body, letterSpacing: 0.56, color: color.textPrimary },
  working: { alignItems: "center", gap: space[16], paddingBottom: space[8] },
  stage: { ...type.body, color: color.textPrimary },
  hint: { ...type.caption, color: color.textSecondary, textAlign: "center" },
  warn: { ...type.fine, color: color.warn, textAlign: "center", marginTop: space[40] },
  over: { ...type.caption, color: color.bad },
  result: { alignItems: "center", gap: space[8] },
  resultTitle: { ...type.title, color: color.textPrimary, marginTop: space[8] },
  hero: {
    fontFamily: type.title.fontFamily,
    fontSize: 50,
    lineHeight: 60,
    color: color.textPrimary,
  },
  caption: { ...type.body, color: color.textSecondary, textAlign: "center" },
  url: { ...type.caption, color: color.textMuted, textAlign: "center" },
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
})
