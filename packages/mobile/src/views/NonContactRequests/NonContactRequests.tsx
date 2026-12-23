import copy from "@obsidion/wallet-features/requests/NonContactRequestsScreen/NonContactRequestsScreen.copy"
import { requestMeta } from "@obsidion/wallet-features/requests/nonContactView"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import {
  Avatar,
  Callout,
  ListRow,
  radius,
  ScreenHeader,
  space,
  Text,
  TextButton,
  usePalette,
} from "@obsidion/mobile-ds"
import {
  bubbleFigure,
  nonContactAsks,
  requestersLine,
  rowWords,
} from "../../logic/contacts/contacts"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import type { OpenedRequest } from "../RequestSheet/RequestSheet"
import { copy as own } from "./NonContactRequests.copy"

/** How many requesters' avatars the entry shows, as the web's. */
const FACES = 3

/** The row at the top of Contacts that opens the requests from people outside them. */
export function NonContactRequestsEntry({
  account,
  onPress,
}: {
  account: WalletAccount
  onPress(): void
}) {
  const { color } = usePalette()
  const asks = nonContactAsks(account.chats)
  if (asks.length === 0) return null
  const tags = [...new Set(asks.map(({ tag }) => tag))].slice(0, FACES)
  return (
    <ListRow
      size="large"
      leading={
        <View style={styles.faces}>
          {tags.map((tag, i) => (
            <View
              key={tag}
              style={[styles.face, { borderColor: color.canvas }, i > 0 && styles.behind]}
            >
              <Avatar name={tag} />
            </View>
          ))}
        </View>
      }
      title={copy.entryTitle}
      subtitle={requestersLine(asks)}
      aside={String(asks.length)}
      onPress={onPress}
    />
  )
}

/**
 * The web's separate inbox for requests from people outside the contact book, newest first. Each
 * opens its sheet, where it is declined or paid, as its bubble in their chat does. These requests
 * never reach Activity, Wallet or the bell.
 */
export function NonContactRequestsScreen({
  engine,
  account,
  onBack,
  onOpenRequest,
}: {
  engine: EngineClient
  account: WalletAccount
  onBack(): void
  onOpenRequest(request: OpenedRequest): void
}) {
  const asks = nonContactAsks(account.chats)
  const [declining, setDeclining] = useState(false)
  const [failed, setFailed] = useState(false)

  // Each request is tried, and one line says if any is still open.
  const declineAll = async () => {
    if (declining) return
    setDeclining(true)
    setFailed(false)
    let open = false
    for (const { request } of asks) {
      if (request.post === "declining") continue
      const reply = await engine.request("declineRequest", { id: request.id })
      if (!reply.ok || !reply.value) open = true
    }
    setDeclining(false)
    setFailed(open)
  }

  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack}>
        {asks.some(({ request }) => request.post !== "declining") && !declining && (
          <TextButton label={copy.declineAll} onPress={() => void declineAll()} />
        )}
      </ScreenHeader>
      <Text variant="caption" tone="secondary">
        {copy.explainer}
      </Text>
      {failed && <Callout tone="bad" {...own.declineAllFailed} announce />}
      {asks.length === 0 ? (
        <Text variant="caption" tone="secondary" align="center">
          {copy.empty.allowed}
        </Text>
      ) : (
        <View style={styles.list}>
          {asks.map(({ tag, line, request }) => {
            const { title, initial } = rowWords({ tag, name: tag })
            return (
              <ListRow
                key={request.id}
                size="large"
                leading={<Avatar name={initial} />}
                title={title}
                subtitle={requestMeta(request, `${line.day}, ${line.time}`)}
                aside={bubbleFigure(line)}
                onPress={() =>
                  onOpenRequest({
                    tag,
                    id: request.id,
                    who: { title, initial },
                    // Paying by their tag finds their account, as the web's pay screen does.
                    canPay: true,
                  })
                }
              />
            )
          })}
        </View>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  faces: { flexDirection: "row" },
  // A rim in the page's color parts each disc from the one it overlaps.
  face: { borderWidth: 2, borderRadius: radius.full },
  behind: { marginLeft: -space[12] },
  list: { gap: space[4] },
})
