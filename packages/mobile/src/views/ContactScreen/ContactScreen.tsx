import type { ActivityItem, ChatLine, EngineFailure } from "@obsidion/mobile-engine/protocol"
import detailCopy from "@obsidion/wallet-features/activity/ContactDetailScreen/ContactDetailScreen.copy"
import chatCopy from "@obsidion/wallet-features/contacts/contactChat.copy"
import { Fragment, useRef, useState } from "react"
import { Alert, StyleSheet, View } from "react-native"
import {
  Button,
  Callout,
  ChatBubble,
  ChatHeader,
  EmptyState,
  NoticeRow,
  space,
  Text,
  Toast,
} from "@obsidion/mobile-ds"
import {
  bubbleFigure,
  bubbleLabel,
  givenName,
  headWords,
  personOf,
  requestParty,
  type Person,
} from "../../logic/contacts/contacts"
import { copy as contactsCopy } from "../../logic/contacts/contacts.copy"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { splitWords } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"
import { ChatScroll } from "../ChatList/ChatList"
import { failureOption, oneOf, type TileOption } from "../FailureMessage/FailureMessage"
import type { PaidRequest } from "../PaySheet/PaySheet"
import type { Renamed } from "../RenameSheet/RenameSheet"
import type { OpenedRequest } from "../RequestSheet/RequestSheet"
import { copy } from "./ContactScreen.copy"

interface Props {
  engine: EngineClient
  account: WalletAccount
  person: Person
  onBack(): void
  /** Called once the page has taken the contact out of the book. */
  onRemoved(): void
  /** Opens the pay sheet for them, filled with the request a send pays. */
  onSend(tag: string, request?: PaidRequest): void
  /** Opens the request sheet, which asks them for money. */
  onAsk(tag: string): void
  /** Opens the rename sheet, which names them in the book. */
  onRename(renamed: Renamed): void
  /** Opens a transfer's detail sheet. */
  onOpen(item: ActivityItem): void
  /** Opens an open request's sheet, where it is answered. */
  onOpenRequest(request: OpenedRequest): void
  /** The dollars of a request that just reached them, which the chat confirms. */
  asked?: string
}

/** An open request's pill is gold, a paid one's green, and a declined or failed one's red. */
const toneOf = (line: ChatLine) =>
  line.error ? "error" : line.request ? "request" : line.settled ? "settled" : "plain"

/**
 * The web's contact page: who they are, the chat the page builds of the transfers and requests with
 * them, and Send and Request, which each open their sheet. A request that just reached them shows
 * over the chat. An open request's bubble opens its sheet, where it is answered: Decline or Send one
 * they sent, Cancel or Remind one the user sent. Someone the user has not saved can be added; a
 * saved contact can be renamed or deleted.
 */
export function ContactScreen({
  engine,
  account,
  person,
  onBack,
  onRemoved,
  onSend,
  onAsk,
  onRename,
  onOpen,
  onOpenRequest,
  asked,
}: Props) {
  const { tag } = person
  const { contact, saved, address } = personOf(account.contacts, person)
  const words = headWords(contact ?? { tag, name: tag })
  const avatar = { name: words.initial }
  const me = { name: account.tag ?? contactsCopy.me }
  const chat = account.chats?.byTag[tag.toLowerCase()] ?? []
  const items = account.activity?.items ?? []
  const [adding, setAdding] = useState(false)
  const [addProblem, setAddProblem] = useState<{ words: string; failure?: EngineFailure }>()
  /** Why the contact could not be deleted. */
  const [problem, setProblem] = useState<EngineFailure>()
  // One question at a time: a second tap before the first shows would ask twice.
  const asking = useRef(false)

  const add = async () => {
    if (!address || adding) return
    setAdding(true)
    setAddProblem(undefined)
    const reply = await engine.request("addContact", { tag, address })
    setAdding(false)
    if (!reply.ok) setAddProblem({ words: copy.errors.addFailed, failure: reply.failure })
    else if (reply.value === "changed") setAddProblem({ words: copy.errors.changed })
  }

  const startRename = () =>
    onRename({ kind: "contact", tag, name: (contact && givenName(contact)) ?? "" })

  const confirmRemove = () => {
    if (asking.current) return
    asking.current = true
    const answered = () => {
      asking.current = false
    }
    Alert.alert(fill(copy.deleteConfirm.title, { name: words.title }), copy.deleteConfirm.body, [
      { text: copy.deleteConfirm.keep, style: "cancel", onPress: answered },
      {
        text: copy.deleteConfirm.delete,
        style: "destructive",
        onPress: () => {
          answered()
          void engine.request("removeContact", { tag }).then((reply) => {
            if (reply.ok) onRemoved()
            else setProblem(reply.failure)
          })
        },
      },
    ])
  }

  const action = (label: string, onPress: () => void) => (saved ? { label, onPress } : undefined)
  // One warning or error at a time: the loudest, and of two as loud, the one higher on the page.
  const unadded: TileOption | undefined =
    addProblem &&
    (addProblem.failure
      ? failureOption("unadded", {
          failure: addProblem.failure,
          reports: engine.reports,
          words: addProblem.words,
        })
      : {
          tone: "neutral",
          node: <Callout key="unadded" tone="neutral" {...splitWords(addProblem.words)} announce />,
        })
  const failed = problem && failureOption("failed", { failure: problem, reports: engine.reports })
  const pick = oneOf([unadded, failed])
  return (
    <>
      <ChatHeader
        title={words.title}
        subtitle={words.subtitle}
        backLabel={copy.back}
        onBack={onBack}
        actionsLabel={copy.actions}
        rename={action(copy.rename, startRename)}
        remove={action(copy.remove, confirmRemove)}
      />
      {!saved && (
        <NoticeRow
          label={copy.unsaved.title}
          action={adding ? copy.unsaved.adding : copy.unsaved.add}
          disabled={adding || !address}
          onPress={() => void add()}
        />
      )}
      {pick(unadded)}
      <ChatScroll
        empty={chat.length === 0}
        over={asked && <Toast message={fill(copy.requested, { tag, amount: asked })} />}
      >
        {chat.length === 0 &&
          (account.chats?.complete ? (
            <EmptyState icon="history-clock" title={copy.empty.title} body={copy.empty.body} />
          ) : (
            <Text variant="caption" tone="secondary" align="center">
              {detailCopy.catchingUp}
            </Text>
          ))}
        {chat.map((line, i) => {
          const item = line.activity && items.find((it) => it.id === line.activity)
          const open = line.request
          return (
            <Fragment key={line.id}>
              {chat[i - 1]?.day !== line.day && (
                <Text variant="captionMed" tone="secondary" align="center">
                  {line.day}
                </Text>
              )}
              <ChatBubble
                side={line.side}
                label={bubbleLabel(line)}
                icon={line.icon}
                tone={toneOf(line)}
                struck={line.struck}
                amount={bubbleFigure(line)}
                memo={line.memo}
                time={line.time}
                tick={line.tick}
                avatar={line.side === "right" ? me : avatar}
                {...(item && {
                  accessibilityLabel: chatCopy.aria.transaction,
                  onPress: () => onOpen(item),
                })}
                {...(open && {
                  accessibilityLabel: chatCopy.aria.request,
                  onPress: () =>
                    onOpenRequest({ id: open.id, ...requestParty(account.contacts, person) }),
                })}
              />
            </Fragment>
          )
        })}
      </ChatScroll>
      {pick(failed)}
      {address && !account.tag && (
        <Text variant="caption" tone="secondary">
          {copy.noTag}
        </Text>
      )}
      <View style={styles.buttons}>
        <View style={styles.button}>
          <Button
            buttonStyle="secondary"
            title={copy.request}
            isDisabled={!address || !account.tag}
            onPress={() => onAsk(tag)}
          />
        </View>
        <View style={styles.button}>
          <Button title={copy.send} isDisabled={!address} onPress={() => onSend(tag)} />
        </View>
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  buttons: { flexDirection: "row", gap: space[12] },
  button: { flex: 1 },
})
