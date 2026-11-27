import type { ActivityItem, EngineFailure, Payment } from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { useEffect, useRef, useState } from "react"
import { Modal, Pressable, Share, StyleSheet, useWindowDimensions, View } from "react-native"
import {
  Button,
  Disc,
  Field,
  Icon,
  opacity,
  Qr,
  QrCard,
  radius,
  ScreenHeader,
  size,
  space,
  Text,
  usePalette,
} from "@obsidion/mobile-ds"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import {
  amountProblem,
  amountText,
  checkAmount,
  payRequest,
  shownAmount,
  type TagCheck,
} from "../../logic/pay/pay"
import { rowTime } from "../../logic/time/time"
import { Debug } from "../FailureMessage/FailureMessage"
import { debugText } from "../../logic/failure/failure"
import { copy } from "./RequestScreen.copy"

/** The first link is made at once, and again once the user stops typing. It sends nothing. */
const MINT_AFTER_MS = 800
const IDLE: TagCheck = { status: "idle" }

interface Props {
  engine: EngineClient
  account: WalletAccount
  /** The amount a request typed into the search asks for. */
  initialAmount?: string
  onBack(): void
}

/** The Activity item that says the link was paid. */
const paidItem = (items: readonly ActivityItem[] | undefined, id: string | undefined) =>
  id === undefined
    ? undefined
    : items?.find(
        (item) =>
          item.id === id && (item.kind === "transfer" || (item.kind === "request" && item.paid)),
      )

/** The Receive page: a code and a link that ask anyone to pay the account. */
export function RequestScreen({ engine, account, initialAmount = "", onBack }: Props) {
  const [amount, setAmount] = useState(initialAmount)
  const [note, setNote] = useState("")
  /** The link made last, and the params it was made for. */
  const [link, setLink] = useState<{ url: string; id: string; params: string }>()
  const [failure, setFailure] = useState<EngineFailure>()
  /** Bumped by Try again and Create new link, to make a link for the same params. */
  const [attempt, setAttempt] = useState(0)
  /** The link Copy link copied last. */
  const [copied, setCopied] = useState<string>()
  const [tagCopied, setTagCopied] = useState(false)
  const [large, setLarge] = useState(false)
  const request = payRequest("request", { amount, note, target: "tag", tag: "" }, IDLE)
  const params = request && JSON.stringify(request.params)
  const named = !!account.tag
  const problem = amountProblem(amount)
  const minted = useRef(false)
  const { color } = usePalette()

  useEffect(() => {
    if (!named || !params) return
    let current = true
    const timer = setTimeout(
      () => {
        minted.current = true
        const asked = JSON.parse(params) as Payment
        void engine.request("createRequestLink", asked).then((reply) => {
          if (!current) return
          setFailure(reply.ok ? undefined : reply.failure)
          if (reply.ok) setLink({ ...reply.value, params })
        })
      },
      minted.current ? MINT_AFTER_MS : 0,
    )
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [engine, named, params, attempt])

  const current = link && link.params === params && !failure ? link.url : undefined
  const isCopied = !!current && copied === current
  const asksAmount = checkAmount(amount) === "ok"
  const paid = paidItem(account.activity?.items, link?.id)
  const tag = `${account.tag}${copy.tagDomain}`

  const onShare = async () => {
    if (!current) return
    const message = engine.demo
      ? copy.demo.shareText
      : asksAmount
      ? fill(copy.shareText.amount, { amount: shownAmount(amount) })
      : copy.shareText.any
    try {
      await Share.share({ message, url: current })
    } catch {
      // The sheet could not open; the code is still on screen to scan.
    }
  }
  const onCopy = async () => {
    if (!current) return
    await Clipboard.setStringAsync(current)
    setCopied(current)
  }
  const onCopyTag = async () => {
    await Clipboard.setStringAsync(tag)
    setTagCopied(true)
  }
  const again = () => {
    setFailure(undefined)
    setAttempt((n) => n + 1)
  }
  const newLink = () => {
    setLink(undefined)
    setAmount("")
    setNote("")
    again()
  }

  if (paid) {
    return (
      <>
        <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
        <View style={styles.received}>
          <Disc icon="check" size={size.resultMark} />
          <Text variant="title" align="center">
            {fill(copy.received, { amount: paid.amount.replace(/^\+/, "") })}
          </Text>
          <Text tone="secondary" align="center">
            {[paid.note, rowTime(paid.ts, Date.now())].filter(Boolean).join(" · ")}
          </Text>
        </View>
        <View style={styles.buttons}>
          <View style={styles.half}>
            <Button buttonStyle="secondary" title={copy.toWallet} onPress={onBack} />
          </View>
          <View style={styles.half}>
            <Button title={copy.newLink} onPress={newLink} />
          </View>
        </View>
      </>
    )
  }

  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      {!named ? (
        <Text tone="secondary">{copy.noTag}</Text>
      ) : (
        <>
          <QrCard
            value={link?.url}
            busy={!current && !failure}
            failed={!!failure}
            label={copy.code}
            title={failure ? copy.notReady : copy.scan}
            lead={failure ? copy.notReadyLine : engine.demo ? copy.demo.payFrom : copy.payFrom}
            action={
              current && (
                <Pressable
                  accessibilityRole="button"
                  hitSlop={space[8]}
                  onPress={() => setLarge(true)}
                  style={({ pressed }) => [styles.inline, pressed && styles.pressed]}
                >
                  <Icon name="qr-code" size={16} color={color.textPrimary} />
                  <Text variant="captionMed">{copy.fullScreen}</Text>
                </Pressable>
              )
            }
            footer={
              <View style={styles.tagRow}>
                <Text variant="caption" tone="secondary">
                  {copy.orTag}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={copy.copyTag}
                  onPress={() => void onCopyTag()}
                  style={({ pressed }) => [styles.tag, pressed && styles.pressed]}
                >
                  <TagChip tag={account.tag ?? ""} copied={tagCopied} />
                </Pressable>
              </View>
            }
          />
          {failure && <Debug text={debugText(failure)} />}
          <Field
            label={copy.amount}
            leading="$"
            value={amount}
            onChangeText={(text) => setAmount(amountText(text))}
            placeholder="0.00"
            keyboardType="decimal-pad"
            error={problem && copy.amountProblem[problem]}
            trailing={
              <Text variant="bodyMed" tone="secondary">
                {copy.currency}
              </Text>
            }
          />
          <Field
            label={copy.note}
            value={note}
            onChangeText={setNote}
            placeholder={copy.notePlaceholder}
            autoCorrect
          />
          <View style={styles.foot}>
            {isCopied && (
              <View style={styles.readyLine}>
                <Ready amount={asksAmount ? shownAmount(amount) : undefined} />
              </View>
            )}
            <View style={styles.buttons}>
              <View style={styles.half}>
                <Button
                  buttonStyle="secondary"
                  icon="share-forward"
                  title={copy.share}
                  isDisabled={!current}
                  onPress={() => void onShare()}
                />
              </View>
              <View style={styles.half}>
                {failure ? (
                  <Button title={copy.tryAgain} onPress={again} />
                ) : (
                  <Button
                    icon={isCopied ? "check" : "copy"}
                    title={isCopied ? copy.copied : copy.copy}
                    isDisabled={!current}
                    onPress={() => void onCopy()}
                  />
                )}
              </View>
            </View>
          </View>
          {current && <LargeCode value={current} visible={large} onClose={() => setLarge(false)} />}
        </>
      )}
    </>
  )
}

function TagChip({ tag, copied }: { tag: string; copied: boolean }) {
  const { color } = usePalette()
  return (
    <View style={[styles.chip, { backgroundColor: color.control, borderColor: color.divider }]}>
      <Text variant="captionMed" tone="secondary">
        <Text variant="captionBold">{tag}</Text>
        {copy.tagDomain}
      </Text>
      <Icon name={copied ? "check" : "copy"} size={16} color={color.textPrimary} />
    </View>
  )
}

function Ready({ amount }: { amount?: string }) {
  const { color } = usePalette()
  return (
    <>
      <Icon name="check" size={16} color={color.textSecondary} />
      <Text variant="caption" tone="secondary">
        <Text variant="captionBold">{copy.ready}</Text>
        {amount ? fill(copy.readyLine.amount, { amount }) : copy.readyLine.any}
      </Text>
    </>
  )
}

/** The code as large as the phone shows it, for a camera across a table. A tap closes it. */
function LargeCode({
  value,
  visible,
  onClose,
}: {
  value: string
  visible: boolean
  onClose(): void
}) {
  const { color } = usePalette()
  const { width, height } = useWindowDimensions()
  const side = Math.min(width, height) - 2 * space[32]
  return (
    <Modal visible={visible} animationType="fade" onRequestClose={onClose}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copy.closeFullScreen}
        onPress={onClose}
        style={[styles.large, { backgroundColor: color.canvas }]}
      >
        <View style={[styles.largeTile, { backgroundColor: color.white }]}>
          <Qr value={value} size={side - 2 * space[16]} label={copy.code} />
        </View>
      </Pressable>
    </Modal>
  )
}

const styles = StyleSheet.create({
  // The buttons sit at the foot of the page, as the redesign's do.
  foot: { flexGrow: 1, justifyContent: "flex-end", gap: space[12] },
  buttons: { flexDirection: "row", gap: space[16] },
  half: { flex: 1 },
  readyLine: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  received: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: space[12] },
  inline: { flexDirection: "row", alignItems: "center", gap: 6 },
  tagRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[12],
  },
  tag: { flexShrink: 1 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[8],
    paddingVertical: 7,
    paddingLeft: space[10],
    paddingRight: space[8],
    borderRadius: radius[8],
    borderWidth: 1,
  },
  pressed: { opacity: opacity.pressed },
  large: { flex: 1, alignItems: "center", justifyContent: "center" },
  largeTile: { padding: space[16], borderRadius: radius[16] },
})
