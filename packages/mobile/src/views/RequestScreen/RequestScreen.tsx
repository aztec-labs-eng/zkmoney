import type { EngineFailure, Payment } from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { Share, StyleSheet, View } from "react-native"
import {
  Announced,
  Button,
  Field,
  haptic,
  QrCard,
  ScreenHeader,
  space,
  Text,
  useHaptic,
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
import { paidRequest, requestLinkCode } from "../../logic/receive/receive"
import { Debug } from "../FailureMessage/FailureMessage"
import { FullScreenCode } from "../FullScreenCode/FullScreenCode"
import { LinkReadyLine } from "../LinkReadyLine/LinkReadyLine"
import { RequestReceived } from "../RequestReceived/RequestReceived"
import { ReportAction } from "../ReportAction/ReportAction"
import { ShareTag } from "../ShareTag/ShareTag"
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

/** The Receive page: a code and a link that ask anyone to pay the account. */
export function RequestScreen({ engine, account, initialAmount = "", onBack }: Props) {
  const [amount, setAmount] = useState(initialAmount)
  const [note, setNote] = useState("")
  /** The link made last, and the params and attempt it was made for. */
  const [link, setLink] = useState<{ url: string; id: string; params: string; attempt: number }>()
  const [failure, setFailure] = useState<EngineFailure>()
  /** Bumped by Try again and Create new link, to make a link for the same params. */
  const [attempt, setAttempt] = useState(0)
  /** The URL Copy link copied last. */
  const [copied, setCopied] = useState<string>()
  // Subscribing makes the page follow the link's short form, which a hand-out publishes.
  const shares = engine.store("requestLink")
  const share = useSyncExternalStore(shares.subscribe, shares.get)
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
          if (reply.ok) setLink({ ...reply.value, params, attempt })
        })
      },
      minted.current ? MINT_AFTER_MS : 0,
    )
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [engine, named, params, attempt])

  const current =
    link && link.params === params && link.attempt === attempt && !failure ? link : undefined
  const code = requestLinkCode(link, share)
  const publishing = code.status === "publishing"
  const notPublished = !!current && code.status === "failed"
  // A failed publish leaves a fresh short link, so a copy of the one before no longer counts.
  const isCopied = !!current && copied === code.url
  const asksAmount = checkAmount(amount) === "ok"
  const paid = paidRequest(account.activity?.items, link?.id)
  useHaptic(paid?.id, "success")

  /** The URL a hand-out gives. The first one publishes the short link. */
  const handOut = async (made: { id: string; url: string }) => {
    const reply = await engine.request("shareRequestLink", { id: made.id })
    // The full link pays too, when the page can't hand out the short one.
    return reply.ok ? reply.value.url : made.url
  }
  const onShare = async () => {
    if (!current) return
    const message = engine.demo
      ? copy.demo.shareText
      : asksAmount
      ? fill(copy.shareText.amount, { amount: shownAmount(amount) })
      : copy.shareText.any
    const url = await handOut(current)
    try {
      await Share.share({ message, url })
    } catch {
      // The sheet could not open; the code is still on screen to scan.
    }
  }
  const onCopy = async () => {
    if (!current) return
    const url = await handOut(current)
    await Clipboard.setStringAsync(url)
    haptic("success")
    setCopied(url)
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

  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      {!named ? (
        <Text tone="secondary">{copy.noTag}</Text>
      ) : paid ? (
        <RequestReceived paid={paid} onBack={onBack} onNewLink={newLink} />
      ) : (
        <>
          <QrCard
            value={code.qrUrl}
            busy={(!current && !failure) || publishing}
            failed={!!failure}
            label={copy.code}
            title={failure ? copy.notReady : copy.scan}
            lead={failure ? copy.notReadyLine : engine.demo ? copy.demo.payFrom : copy.payFrom}
            // Kept while a new link mints, so the card holds its height.
            action={
              link && !failure && <FullScreenCode value={current && code.qrUrl} label={copy.code} />
            }
            footer={<ShareTag tag={account.tag ?? ""} />}
          />
          {failure && (
            <>
              <Debug text={debugText(failure)} />
              <ReportAction failure={failure} title={copy.notReady} reports={engine.reports} />
            </>
          )}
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
            {notPublished ? (
              <Announced variant="caption" tone="bad" align="center">
                {copy.notPublished}
              </Announced>
            ) : (
              isCopied && <LinkReadyLine amount={asksAmount ? shownAmount(amount) : undefined} />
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
        </>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  // The buttons sit at the foot of the page, as the redesign's do.
  foot: { flexGrow: 1, justifyContent: "flex-end", gap: space[12] },
  buttons: { flexDirection: "row", gap: space[16] },
  half: { flex: 1 },
})
