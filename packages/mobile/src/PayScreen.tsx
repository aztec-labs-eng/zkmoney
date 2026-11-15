import type { EngineAccount, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState } from "react"
import { AccessibilityInfo, Alert, Share, StyleSheet, Text, View } from "react-native"
import { dollars } from "./amount"
import type { EngineClient } from "./engineClient"
import { failureWords } from "./failure"
import { copy as failureCopy } from "./failure.copy"
import {
  afterFindTag,
  afterPay,
  amountText,
  checkAmount,
  EMPTY_FORM,
  payRequest,
  shownAmount,
  type PayForm,
  type PayMode,
  type PayOutcome,
  type TagCheck,
} from "./pay"
import { copy, fill } from "./PayScreen.copy"
import { color, space, typography } from "./theme"
import {
  card,
  Choice,
  Cta,
  Failure,
  Field,
  Header,
  Message,
  Screen,
  TextButton,
  type Hint,
} from "./ui"

interface Props {
  engine: EngineClient
  mode: PayMode
  /** The signed-in account, or the last one the page reported once it holds none. */
  account: EngineAccount
  /** The page holds no account any more: iOS ended its process. */
  signedOut: boolean
  onClose(): void
}

/** A tag is looked up once the user stops typing. */
const LOOKUP_AFTER_MS = 400
const IDLE: TagCheck = { status: "idle" }
const CHECKING: TagCheck = { status: "checking" }

/** Sends funds to a tag or into a paylink, or makes a link that asks for them. */
export function PayScreen({ engine, mode, account, signedOut, onClose }: Props) {
  const [form, setForm] = useState(EMPTY_FORM)
  const [looked, setLooked] = useState(CHECKING)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<EngineFailure>()
  const [outcome, setOutcome] = useState<PayOutcome>()
  const sending = mode === "send"
  const toTag = sending && form.target === "tag"
  const typed = form.tag.trim()
  const tag = toTag && typed ? looked : IDLE
  const change = (fields: Partial<PayForm>) => {
    setForm((last) => ({ ...last, ...fields }))
    setFailure(undefined)
  }

  useEffect(() => {
    if (!toTag || !typed) return
    setLooked(CHECKING)
    let current = true
    const timer = setTimeout(() => {
      void engine.request("findTag", { tag: typed }).then((reply) => {
        if (current) setLooked(afterFindTag(reply, typed))
      })
    }, LOOKUP_AFTER_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [engine, toTag, typed])

  // A form has nothing to send from. An outcome stays: its link exists nowhere else.
  useEffect(() => {
    if (signedOut && !outcome && !busy) onClose()
  }, [signedOut, outcome, busy, onClose])

  const { balance } = account
  const request = payRequest(mode, form, tag, balance)
  const onSubmit = async () => {
    if (!request) return
    setBusy(true)
    setFailure(undefined)
    // Only a payment may ask the passkey, and only from this tap.
    const reply =
      request.method === "createRequestLink"
        ? await engine.request(request.method, request.params)
        : await engine.requestSigned(request.method, request.params)
    const next = afterPay(request, reply)
    setBusy(false)
    setFailure(next.failure)
    setOutcome(next.outcome)
  }

  if (outcome) return <Outcome outcome={outcome} amount={form.amount} onClose={onClose} />

  const words = sending ? copy.send : copy.request
  const lead =
    sending && !balance
      ? copy.send.leadUnread
      : fill(words.lead, { amount: balance ? dollars(balance.atomic, balance.decimals) : "" })
  return (
    <Screen spread>
      <View style={styles.form}>
        <Header title={words.title} lead={lead} />
        <Field
          label={copy.amount}
          value={form.amount}
          onChangeText={(text) => change({ amount: amountText(text) })}
          placeholder="0.00"
          prefix="$"
          keyboardType="decimal-pad"
          editable={!busy}
          hint={amountHint(form.amount, sending, balance)}
        />
        {sending && (
          <Choice
            label={copy.to}
            options={[
              { value: "tag", label: copy.toTag },
              { value: "link", label: copy.toLink },
            ]}
            value={form.target}
            disabled={busy}
            onChange={(target) => change({ target })}
          />
        )}
        {toTag && (
          <Field
            label={copy.tag}
            value={form.tag}
            onChangeText={(text) => change({ tag: text })}
            placeholder={copy.tagPlaceholder}
            autoCapitalize="none"
            editable={!busy}
            hint={tagHint(tag)}
          />
        )}
        {sending && !toTag && <Text style={styles.hint}>{copy.linkHint}</Text>}
        <Field
          label={copy.note}
          value={form.note}
          onChangeText={(note) => change({ note })}
          autoCorrect
          editable={!busy}
        />
      </View>

      <View style={styles.actions}>
        {failure && (
          <Message>
            <Failure failure={failure} />
          </Message>
        )}
        {busy && sending && <Text style={styles.hint}>{copy.working}</Text>}
        <Cta
          kind="gradient"
          label={submitLabel(mode, form)}
          busy={busy}
          disabled={!request}
          onPress={() => void onSubmit()}
        />
        {!busy && <TextButton label={copy.cancel} onPress={onClose} />}
      </View>
    </Screen>
  )
}

function submitLabel(mode: PayMode, form: PayForm): string {
  if (mode === "request") return copy.request.submit
  // Before an amount is typed, the button names no figure.
  const amount = checkAmount(form.amount) === "ok" ? shownAmount(form.amount) : ""
  const label = form.target === "link" ? copy.send.submitLink : copy.send.submitTag
  return fill(label, { amount }).replace(/ +/g, " ").trim()
}

function amountHint(
  amount: string,
  sending: boolean,
  balance: EngineAccount["balance"],
): Hint | undefined {
  switch (checkAmount(amount, sending ? balance : undefined)) {
    case "over":
      return { text: copy.over, tone: "bad" }
    case "invalid":
      return { text: copy.invalidAmount, tone: "bad" }
    case "blank":
      return sending ? undefined : { text: copy.anyAmount, tone: "plain" }
    default:
      return undefined
  }
}

function tagHint(tag: TagCheck): Hint | undefined {
  switch (tag.status) {
    case "checking":
      return { text: copy.checking, tone: "plain" }
    case "payable":
      return { text: fill(copy.payable, { tag: `@${tag.tag}` }), tone: "good" }
    case "unknown":
      return { text: fill(copy.unknown, { tag: `@${tag.tag}` }), tone: "bad" }
    case "invalid":
      return { text: copy.invalidTag, tone: "bad" }
    case "failed":
      return { text: failureWords(tag.failure, failureCopy), tone: "bad" }
    default:
      return undefined
  }
}

/** What a payment made, with its link to share when it made one. */
function Outcome({
  outcome,
  amount,
  onClose,
}: {
  outcome: PayOutcome
  amount: string
  onClose(): void
}) {
  const [shared, setShared] = useState(false)
  const figure = shownAmount(amount)
  const words =
    outcome.kind === "sent"
      ? {
          title: copy.sent.title,
          lead: fill(copy.sent.lead, { amount: figure, tag: `@${outcome.tag}` }),
        }
      : !outcome.asks
        ? { title: copy.link.title, lead: fill(copy.link.lead, { amount: figure }) }
        : {
            title: copy.asked.title,
            lead:
              checkAmount(amount) === "ok"
                ? fill(copy.asked.lead, { amount: figure })
                : copy.asked.leadAny,
          }
  // VoiceOver's focus is on the form's button, which is gone.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${words.title}. ${words.lead}`)
  }, [words.title, words.lead])

  if (outcome.kind === "sent") {
    return (
      <Screen spread>
        <Header {...words} />
        <Cta kind="gradient" label={copy.done} onPress={onClose} />
      </Screen>
    )
  }
  const { url, asks } = outcome
  const onShare = async () => {
    try {
      const { action } = await Share.share({ url })
      if (action === Share.sharedAction) setShared(true)
    } catch {
      // The sheet could not open: the link stays on screen, to select and copy.
    }
  }
  // A paylink holds funds, and its link is on this screen alone.
  const onDone = () => {
    if (asks || shared) return onClose()
    const { title, body, stay, leave } = copy.link.leave
    Alert.alert(title, body, [
      { text: stay, style: "cancel" },
      { text: leave, style: "destructive", onPress: onClose },
    ])
  }
  return (
    <Screen spread>
      <View style={styles.form}>
        <Header {...words} />
        <View style={styles.link}>
          <Text style={styles.url} selectable>
            {url}
          </Text>
        </View>
        {!asks && <Text style={styles.hint}>{copy.link.keep}</Text>}
      </View>
      <View style={styles.actions}>
        <Cta kind="gradient" label={copy.share} onPress={() => void onShare()} />
        <TextButton label={copy.done} onPress={onDone} />
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({
  form: { gap: space[16] },
  actions: { gap: space[12] },
  hint: { ...typography.body, color: color.textSecondary, paddingHorizontal: space[4] },
  link: { ...card, paddingVertical: space[16] },
  url: { ...typography.body, color: color.textPrimary },
})
