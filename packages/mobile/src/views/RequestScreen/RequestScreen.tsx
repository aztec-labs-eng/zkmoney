import type { EngineFailure, Payment } from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { useEffect, useRef, useState } from "react"
import { Share, StyleSheet, View } from "react-native"
import { Button, Field, QrCard, ScreenHeader, space, Text } from "@obsidion/mobile-ds"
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
import { FailureMessage } from "../FailureMessage/FailureMessage"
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

/** The Receive page: a code and a link that ask anyone to pay the account. */
export function RequestScreen({ engine, account, initialAmount = "", onBack }: Props) {
  const [amount, setAmount] = useState(initialAmount)
  const [note, setNote] = useState("")
  /** The link made last, and the params it was made for. */
  const [link, setLink] = useState<{ url: string; params: string }>()
  const [failure, setFailure] = useState<EngineFailure>()
  /** The link Copy link copied last. */
  const [copied, setCopied] = useState<string>()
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
  const isCopied = !!current && copied === current
  const onShare = async () => {
    if (!current) return
    const message = engine.demo
      ? copy.demo.shareText
      : checkAmount(amount) === "ok"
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

  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      {!named ? (
        <Text tone="secondary">{copy.noTag}</Text>
      ) : (
        <>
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
          <QrCard
            value={link?.url}
            busy={!current}
            label={copy.code}
            title={copy.scan}
            lead={engine.demo ? copy.demo.payFrom : copy.payFrom}
          />
          {failure && <FailureMessage failure={failure} reports={engine.reports} />}
          <View style={styles.foot}>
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
              <Button
                icon={isCopied ? "check" : "copy"}
                title={isCopied ? copy.copied : copy.copy}
                isDisabled={!current}
                onPress={() => void onCopy()}
              />
            </View>
          </View>
        </>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  // The buttons sit at the foot of the page, as the redesign's do.
  foot: { flexGrow: 1, flexDirection: "row", alignItems: "flex-end", gap: space[16] },
  half: { flex: 1 },
})
