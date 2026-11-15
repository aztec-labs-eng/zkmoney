import type { EngineAccount, EngineFailure, Payment } from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState } from "react"
import { Share, StyleSheet, Text, View } from "react-native"
import type { EngineClient } from "./engineClient"
import { fill } from "./fill"
import {
  amountProblem,
  amountText,
  checkAmount,
  payRequest,
  shownAmount,
  type TagCheck,
} from "./pay"
import { Qr } from "./Qr"
import { copy } from "./RequestScreen.copy"
import { color, radius, space, type } from "./theme"
import { Button, Failure, Field, RoundButton } from "./ui"

/** The first link is made at once, and again once the user stops typing. It sends nothing. */
const MINT_AFTER_MS = 800
const IDLE: TagCheck = { status: "idle" }
const QR_SIZE = 156

interface Props {
  engine: EngineClient
  account: EngineAccount
  onBack(): void
}

/** The web wallet's New request page: a code and a link that ask anyone to pay the account. */
export function RequestScreen({ engine, account, onBack }: Props) {
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  /** The link made last, and the params it was made for. */
  const [link, setLink] = useState<{ url: string; params: string }>()
  const [failure, setFailure] = useState<EngineFailure>()
  const request = payRequest("request", { amount, note, target: "tag", tag: "" }, IDLE)
  const params = request && JSON.stringify(request.params)
  const named = !!account.tag
  const problem = amountProblem(amount)
  const minted = useRef(false)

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
          if (reply.ok) setLink({ url: reply.value.url, params })
        })
      },
      minted.current ? MINT_AFTER_MS : 0,
    )
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [engine, named, params])

  const current = link && link.params === params ? link.url : undefined
  const onShare = async () => {
    if (!current) return
    const message =
      checkAmount(amount) === "ok"
        ? fill(copy.shareText.amount, { amount: shownAmount(amount) })
        : copy.shareText.any
    try {
      await Share.share({ message, url: current })
    } catch {
      // The sheet could not open; the code is still on screen to scan.
    }
  }

  return (
    <>
      <View style={styles.head}>
        <RoundButton icon="arrow-left" iconSize={18} label={copy.back} onPress={onBack} />
        <Text style={styles.title} accessibilityRole="header">
          {copy.title}
        </Text>
        <View style={styles.headSpacer} />
      </View>
      {!named ? (
        <Text style={styles.lead}>{copy.noTag}</Text>
      ) : (
        <>
          <Field
            label={copy.amount}
            large
            leading="$"
            value={amount}
            onChangeText={(text) => setAmount(amountText(text))}
            placeholder="0.00"
            keyboardType="decimal-pad"
            error={problem && copy.amountProblem[problem]}
            trailing={<Text style={styles.unit}>{copy.currency}</Text>}
          />
          <Field
            label={copy.note}
            aside={<Text style={styles.optional}>{copy.optional}</Text>}
            value={note}
            onChangeText={setNote}
            placeholder={copy.notePlaceholder}
            autoCorrect
          />
          <View style={styles.code}>
            <View style={styles.qr}>
              {link ? (
                <Qr value={link.url} size={QR_SIZE} busy={!current} label={copy.code} />
              ) : (
                <View style={styles.qrEmpty} />
              )}
            </View>
            <View style={styles.codeText}>
              <Text style={styles.codeTitle}>{copy.scan}</Text>
              <Text style={styles.lead}>{copy.payFrom}</Text>
            </View>
          </View>
          {failure && <Failure failure={failure} />}
          <Button
            icon="share-forward"
            label={copy.share}
            disabled={!current}
            onPress={() => void onShare()}
          />
        </>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  headSpacer: { width: 40 },
  title: { ...type.title, color: color.textPrimary },
  lead: { ...type.body, color: color.textSecondary },
  unit: {
    ...type.field,
    fontFamily: type.bodyBold.fontFamily,
    color: color.textSecondary,
    paddingHorizontal: 10,
    paddingVertical: space[4],
    borderRadius: radius.full,
    overflow: "hidden",
    backgroundColor: "rgba(255, 255, 255, 0.06)",
  },
  optional: { ...type.field, color: color.textSecondary },
  code: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[16],
    padding: 14,
    borderRadius: radius[22],
    borderWidth: 1,
    borderColor: color.pill,
    backgroundColor: color.group,
  },
  qr: { padding: 10, borderRadius: 14, backgroundColor: color.white },
  qrEmpty: { width: QR_SIZE, height: QR_SIZE },
  codeText: { flex: 1, gap: space[8] },
  codeTitle: { ...type.heading, color: color.textPrimary },
})
