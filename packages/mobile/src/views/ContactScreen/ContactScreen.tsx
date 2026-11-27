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
import type { Reports } from "../../logic/report/report"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { ReportAction } from "../ReportAction/ReportAction"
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
 * The web's contact page: who they are, the transfers with them as a chat, and Send. Someone the
 * user has not saved can be added; a saved contact can be renamed or deleted.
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
  const [addProblem, setAddProblem] = useState<{ words: string; failure?: EngineFailure }>()
  /** The name being typed, while the rename form is open. */
  const [draft, setDraft] = useState<string>()
  const [renaming, setRenaming] = useState(false)
  const [problem, setProblem] = useState<Problem>()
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

  const startRename = () => {
    setProblem(undefined)
    setDraft((contact && givenName(contact)) ?? "")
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

  const action = (label: string, onPress: () => void) => (saved ? { label, onPress } : undefined)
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
      {addProblem && (
        <View style={styles.problem}>
          <Announced tone="bad">{addProblem.words}</Announced>
          {addProblem.failure && (
            <ReportAction
              failure={addProblem.failure}
              title={addProblem.words}
              reports={engine.reports}
            />
          )}
        </View>
      )}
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
      {draft === undefined ? (
        <>
          {problem && <ProblemLine problem={problem} reports={engine.reports} />}
          <Button title={copy.send} isDisabled={!address} onPress={() => onSend(tag)} />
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
          {problem && typeof problem !== "string" && (
            <FailureMessage failure={problem} reports={engine.reports} />
          )}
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

function ProblemLine({ problem, reports }: { problem: Problem; reports: Reports }) {
  return typeof problem === "string" ? (
    <Announced tone="bad">{problem}</Announced>
  ) : (
    <FailureMessage failure={problem} reports={reports} />
  )
}

const styles = StyleSheet.create({
  chat: { flexGrow: 1, gap: space[24] },
  form: { gap: space[12] },
  problem: { gap: space[4] },
  buttons: { flexDirection: "row", gap: space[12] },
  button: { flex: 1 },
})
