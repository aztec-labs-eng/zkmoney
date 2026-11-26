import type { ActivityItem, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { Fragment, useRef, useState } from "react"
import { Alert, StyleSheet, View } from "react-native"
import {
  Announced,
  Button,
  ChatBubble,
  ChatHeader,
  EmptyState,
  Field,
  NoticeRow,
  space,
  Text,
} from "@obsidion/mobile-ds"
import { chatOf, givenName, headWords, personOf, type Person } from "../../logic/contacts/contacts"
import { copy as contactsCopy } from "../../logic/contacts/contacts.copy"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { amountProblem, amountText, contactRequest, shownAmount } from "../../logic/pay/pay"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./ContactScreen.copy"

interface Props {
  engine: EngineClient
  account: WalletAccount
  person: Person
  onBack(): void
  /** Called once the page has taken the contact out of the book. */
  onRemoved(): void
  onSend(tag: string): void
  /** Opens a transfer's detail sheet. */
  onOpen(item: ActivityItem): void
}

/** A draft's problem: the words the page shows, or the page's failure. */
type Problem = string | EngineFailure

/**
 * The web's contact page: who they are, the transfers with them as a chat, Send, and Request, which
 * asks them for an amount over XMTP. Someone the user has not saved can be added; a saved contact
 * can be renamed or deleted.
 */
export function ContactScreen({
  engine,
  account,
  person,
  onBack,
  onRemoved,
  onSend,
  onOpen,
}: Props) {
  const { tag } = person
  const { contact, saved, address } = personOf(account.contacts, person)
  const words = headWords(contact ?? { tag, name: tag })
  const avatar = { name: words.initial }
  const me = { name: account.tag ?? contactsCopy.me }
  const chat = chatOf(account.activity?.items ?? [], { tag, address }, Date.now())
  const [adding, setAdding] = useState(false)
  const [addProblem, setAddProblem] = useState<string>()
  /** The name being typed, while the rename form is open. */
  const [draft, setDraft] = useState<string>()
  const [renaming, setRenaming] = useState(false)
  const [problem, setProblem] = useState<Problem>()
  /** The request being written, while its form is open. */
  const [ask, setAsk] = useState<{ amount: string; note: string }>()
  const [requesting, setRequesting] = useState(false)
  /** What the last request asked, once the contact has it. */
  const [requested, setRequested] = useState<string>()
  const asked = ask && contactRequest(ask, tag)
  // One question at a time: a second tap before the first shows would ask twice.
  const asking = useRef(false)

  const add = async () => {
    if (!address || adding) return
    setAdding(true)
    setAddProblem(undefined)
    const reply = await engine.request("addContact", { tag, address })
    setAdding(false)
    if (!reply.ok) setAddProblem(copy.errors.addFailed)
    else if (reply.value === "changed") setAddProblem(copy.errors.changed)
  }

  const startRename = () => {
    setProblem(undefined)
    setRequested(undefined)
    setDraft((contact && givenName(contact)) ?? "")
  }

  const startRequest = () => {
    setProblem(undefined)
    setRequested(undefined)
    setAsk({ amount: "", note: "" })
  }

  const request = async () => {
    if (!ask || !asked || requesting) return
    setRequesting(true)
    setProblem(undefined)
    const reply = await engine.request("requestFromContact", asked)
    setRequesting(false)
    if (!reply.ok) return setProblem(reply.failure)
    setAsk(undefined)
    setRequested(fill(copy.requestForm.sent, { amount: shownAmount(ask.amount), tag }))
  }

  const rename = async () => {
    if (draft === undefined || renaming) return
    // A 0x… name reads as an address saved before its tag resolved, so it would never show.
    if (/^0x[0-9a-f]+$/i.test(draft.trim())) return setProblem(copy.errors.aliasIsAddress)
    setRenaming(true)
    setProblem(undefined)
    const reply = await engine.request("renameContact", { tag, name: draft })
    setRenaming(false)
    if (reply.ok) return setDraft(undefined)
    setProblem(reply.failure.code === "contact.nameTaken" ? copy.errors.aliasTaken : reply.failure)
  }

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

  // The header's actions wait while a request is being written, so its form never hides another.
  const action = (label: string, onPress: () => void) =>
    saved && !ask ? { label, onPress } : undefined
  return (
    <>
      <ChatHeader
        title={words.title}
        subtitle={words.subtitle}
        avatar={avatar}
        backLabel={copy.back}
        onBack={onBack}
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
      {addProblem && <Announced tone="bad">{addProblem}</Announced>}
      {chat.length === 0 ? (
        <EmptyState art="chat" title={copy.empty.title} body={copy.empty.body} />
      ) : (
        <View style={styles.chat}>
          {chat.map((line, i) => (
            <Fragment key={line.item.id}>
              {chat[i - 1]?.day !== line.day && (
                <Text variant="captionMed" tone="secondary" align="center">
                  {line.day}
                </Text>
              )}
              <ChatBubble
                side={line.side}
                state={line.state}
                label={line.label}
                amount={line.amount}
                memo={line.memo}
                time={line.time}
                avatar={line.side === "right" ? me : avatar}
                accessibilityLabel={contactsCopy.chat.open}
                onPress={() => onOpen(line.item)}
              />
            </Fragment>
          ))}
        </View>
      )}
      {ask ? (
        <View style={styles.form}>
          <Text variant="bodyBold">{fill(copy.requestForm.title, { tag })}</Text>
          <Field
            label={copy.requestForm.amount}
            leading="$"
            value={ask.amount}
            onChangeText={(text) => setAsk({ ...ask, amount: amountText(text) })}
            editable={!requesting}
            placeholder="0.00"
            keyboardType="decimal-pad"
            autoFocus
            error={amountError(ask.amount)}
            trailing={
              <Text variant="bodyMed" tone="secondary">
                {copy.requestForm.currency}
              </Text>
            }
          />
          <Field
            label={copy.requestForm.note}
            placeholder={copy.requestForm.notePlaceholder}
            value={ask.note}
            onChangeText={(note) => setAsk({ ...ask, note })}
            editable={!requesting}
            onSubmitEditing={() => void request()}
            autoCorrect
          />
          {problem && <ProblemLine problem={problem} />}
          <View style={styles.buttons}>
            <View style={styles.button}>
              <Button
                buttonStyle="secondary"
                title={copy.requestForm.cancel}
                isDisabled={requesting}
                onPress={() => {
                  setProblem(undefined)
                  setAsk(undefined)
                }}
              />
            </View>
            <View style={styles.button}>
              <Button
                title={requesting ? copy.requestForm.sending : copy.request}
                busy={requesting}
                isDisabled={!asked}
                onPress={() => void request()}
              />
            </View>
          </View>
        </View>
      ) : draft === undefined ? (
        <>
          {requested && <Announced tone="good">{requested}</Announced>}
          {problem && <ProblemLine problem={problem} />}
          {address && !account.tag && (
            <Text variant="caption" tone="secondary">
              {copy.requestForm.noTag}
            </Text>
          )}
          <View style={styles.buttons}>
            <View style={styles.button}>
              <Button
                buttonStyle="secondary"
                title={copy.request}
                isDisabled={!address || !account.tag}
                onPress={startRequest}
              />
            </View>
            <View style={styles.button}>
              <Button title={copy.send} isDisabled={!address} onPress={() => onSend(tag)} />
            </View>
          </View>
        </>
      ) : (
        <View style={styles.form}>
          <Text variant="bodyBold">{copy.rename}</Text>
          <Field
            label={copy.renameForm.name}
            placeholder={copy.renameForm.placeholder}
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={() => void rename()}
            autoFocus
            error={typeof problem === "string" ? problem : undefined}
          />
          <Text variant="caption" tone="secondary">
            {fill(copy.renameForm.blankTag, { tag })}
          </Text>
          {problem && typeof problem !== "string" && <FailureMessage failure={problem} />}
          <View style={styles.buttons}>
            <View style={styles.button}>
              <Button
                buttonStyle="secondary"
                title={copy.renameForm.cancel}
                isDisabled={renaming}
                onPress={() => {
                  setProblem(undefined)
                  setDraft(undefined)
                }}
              />
            </View>
            <View style={styles.button}>
              <Button
                title={renaming ? copy.renameForm.saving : copy.renameForm.save}
                isDisabled={renaming}
                onPress={() => void rename()}
              />
            </View>
          </View>
        </View>
      )}
    </>
  )
}

/** Why a typed amount cannot be asked for: none for a blank or a zero, which only disable. */
function amountError(amount: string): string | undefined {
  const problem = amountProblem(amount)
  return problem && copy.requestForm.amountProblem[problem]
}

function ProblemLine({ problem }: { problem: Problem }) {
  return typeof problem === "string" ? (
    <Announced tone="bad">{problem}</Announced>
  ) : (
    <FailureMessage failure={problem} />
  )
}

const styles = StyleSheet.create({
  chat: { flexGrow: 1, gap: space[24] },
  form: { gap: space[12] },
  buttons: { flexDirection: "row", gap: space[12] },
  button: { flex: 1 },
})
