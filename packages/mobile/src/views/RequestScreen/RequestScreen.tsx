import type { EngineAccount, EngineFailure, Payment } from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState } from "react"
import { Share, StyleSheet, View } from "react-native"
import { Button, Field, Pill, QrCard, ScreenHeader, Text } from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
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
  account: EngineAccount
  onBack(): void
}

/** The Receive page: a code and a link that ask anyone to pay the account. */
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
            trailing={<Pill label={copy.currency} />}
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
            lead={copy.payFrom}
          />
          {failure && <FailureMessage failure={failure} />}
          <View style={styles.foot}>
            <Button
              icon="share-forward"
              title={copy.share}
              isDisabled={!current}
              onPress={() => void onShare()}
            />
          </View>
        </>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  // The share button sits at the foot of the page, as the redesign's does.
  foot: { flexGrow: 1, justifyContent: "flex-end" },
})
