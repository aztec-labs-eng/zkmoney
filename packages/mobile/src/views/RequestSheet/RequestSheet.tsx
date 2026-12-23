import type { ChatLine, ChatRequest, EngineFailure } from "@obsidion/mobile-engine/protocol"
import detailCopy from "@obsidion/wallet-features/activity/ContactDetailScreen/ContactDetailScreen.copy"
import requestCopy from "@obsidion/wallet-features/contacts/RequestDetailModal/RequestDetailModal.copy"
import { useRef, useState } from "react"
import { Alert, StyleSheet, View } from "react-native"
import {
  Avatar,
  Button,
  Callout,
  type DetailItem,
  DetailRows,
  Sheet,
  SheetHead,
  size,
  space,
} from "@obsidion/mobile-ds"
import { bubbleFigure } from "../../logic/contacts/contacts"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { splitWords } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import type { PaidRequest } from "../PaySheet/PaySheet"
import { copy as txCopy } from "../TxDetailSheet/TxDetailSheet.copy"
import { copy } from "./RequestSheet.copy"

/** The request a bubble opened: whose chat it is in, and what the sheet needs of the page. */
export interface OpenedRequest {
  tag: string
  id: string
  /** How the page names the contact, and their avatar's letter. */
  who: { title: string; initial: string }
  /** False while the contact has no address to pay. */
  canPay: boolean
}

/**
 * An open request's detail, which its bubble opens: what it asks for and when, then the web's
 * answers to it. Decline or Send one the contact sent; Cancel one the user sent, with Retry when it
 * failed to go out.
 */
export function RequestSheet({
  engine,
  line,
  request,
  who,
  canPay,
  contact,
  onPay,
  onClose,
}: {
  engine: EngineClient
  /** The request's bubble, for its amount, day and time. */
  line: ChatLine
  request: ChatRequest
  who: OpenedRequest["who"]
  canPay: boolean
  /** The chat its mark opens: the contact's, when that chat is not already open. */
  contact?: { name: string; open(): void }
  /** Opens the pay sheet on the request. */
  onPay(request: PaidRequest): void
  onClose(): void
}) {
  const [busy, setBusy] = useState<"answer" | "retry">()
  const [problem, setProblem] = useState<string | EngineFailure>()
  // One question at a time: a second tap before the first shows would ask twice.
  const asking = useRef(false)

  const answer = async (method: "declineRequest" | "cancelRequest") => {
    if (busy) return
    setBusy("answer")
    setProblem(undefined)
    const reply = await engine.request(method, { id: request.id })
    setBusy(undefined)
    if (!reply.ok) return setProblem(reply.failure)
    if (!reply.value)
      return setProblem(
        method === "declineRequest" ? copy.errors.declineFailed : copy.errors.cancelFailed,
      )
    onClose()
  }

  // The page finds the contact again before it says the request is on its way.
  const retry = async () => {
    if (busy) return
    setBusy("retry")
    setProblem(undefined)
    const reply = await engine.request("retryRequest", { id: request.id })
    setBusy(undefined)
    if (!reply.ok) setProblem(reply.failure)
  }

  const confirmCancel = () => {
    if (asking.current) return
    asking.current = true
    const answered = () => {
      asking.current = false
    }
    Alert.alert(txCopy.cancelRequest.title, undefined, [
      { text: copy.cancelConfirm.keep, style: "cancel", onPress: answered },
      {
        text: requestCopy.cancel.action,
        style: "destructive",
        onPress: () => {
          answered()
          void answer("cancelRequest")
        },
      },
    ])
  }

  const { post } = request
  const status =
    busy === "retry" || post === "sending" ? "sending" : post === "failed" ? post : "pending"
  const declining = busy === "answer" || post === "declining"
  const rows: DetailItem[] = [
    [requestCopy.rows.amount, bubbleFigure(line)],
    ...(request.note ? [[requestCopy.rows.note, request.note] as const] : []),
    [requestCopy.rows.date, `${line.day}, ${line.time}`],
    [requestCopy.rows.status, requestCopy.status[status]],
  ]
  const [quiet, main] = request.incoming
    ? [
        {
          title: detailCopy.actions.decline,
          busy: declining,
          isDisabled: declining,
          onPress: () => void answer("declineRequest"),
        },
        {
          title: detailCopy.actions.send,
          isDisabled: declining || !canPay,
          onPress: () =>
            onPay({
              id: request.id,
              amount: request.amount,
              ...(request.note && { note: request.note }),
            }),
        },
      ]
    : [
        {
          title: detailCopy.actions.cancel,
          busy: busy === "answer",
          isDisabled: !!busy,
          onPress: confirmCancel,
        },
        ...(post === "failed"
          ? [
              {
                title: requestCopy.retry,
                busy: busy === "retry",
                isDisabled: !!busy,
                onPress: () => void retry(),
              },
            ]
          : []),
      ]
  return (
    <Sheet onClose={onClose}>
      <SheetHead
        title={requestCopy.title}
        subtitle={who.title}
        mark={<Avatar name={who.initial} size={size.sheetAvatar} />}
        markAction={
          contact && {
            label: fill(txCopy.openContact, { name: contact.name }),
            onPress: contact.open,
          }
        }
      />
      <DetailRows rows={rows} />
      {problem &&
        (typeof problem === "string" ? (
          <Callout tone="bad" {...splitWords(problem)} announce />
        ) : (
          <FailureMessage failure={problem} reports={engine.reports} />
        ))}
      <View style={styles.buttons}>
        <View style={styles.half}>
          <Button buttonStyle="secondary" {...quiet} />
        </View>
        {main && (
          <View style={styles.half}>
            <Button {...main} />
          </View>
        )}
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
})
