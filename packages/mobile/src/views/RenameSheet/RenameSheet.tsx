import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import { Button, Field, Sheet, SheetHead, space, Text } from "@obsidion/mobile-ds"
import { nameIsAddress } from "../../logic/contacts/contacts"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { shortAddress } from "../../logic/withdraw/withdraw"
import { copy as contactCopy } from "../ContactScreen/ContactScreen.copy"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy as walletCopy } from "../L1WalletScreen/L1WalletScreen.copy"
import { copy as payCopy } from "../PaySheet/PaySheet.copy"
import { copy } from "./RenameSheet.copy"

/** What the sheet renames, with the name the user gave it so far, if any. */
export type Renamed =
  | { kind: "contact"; tag: string; name: string }
  | { kind: "l1Wallet"; address: string; name: string }

interface Props {
  engine: EngineClient
  renamed: Renamed
  /** Called once the name is saved, and when the person closes the sheet. */
  onClose(): void
}

/**
 * Rename, from a contact's or a saved wallet's ⋯: Send's head, the name in Send's message pill, and
 * Save. A blank name shows the tag or address instead. The sheet closes once the name is saved, and
 * a name it can't take, or a failed save, shows above Save. Closing it before Save keeps the old
 * name.
 */
export function RenameSheet({ engine, renamed, onClose }: Props) {
  const [draft, setDraft] = useState(renamed.name)
  const [saving, setSaving] = useState(false)
  /** The words under the field, or the failed save's failure. */
  const [problem, setProblem] = useState<string | EngineFailure>()
  const contact = renamed.kind === "contact"
  const words = contact
    ? {
        ...copy.contact,
        title: contactCopy.rename,
        subtitle: fill(payCopy.tag.subtitle, { tag: renamed.tag }),
        blank: fill(copy.contact.blank, { tag: renamed.tag }),
      }
    : {
        ...copy.l1Wallet,
        title: walletCopy.rename,
        subtitle: shortAddress(renamed.address),
        blank: fill(copy.l1Wallet.blank, { address: shortAddress(renamed.address) }),
      }
  const error = typeof problem === "string" ? problem : undefined

  const save = async () => {
    if (saving) return
    if (contact && nameIsAddress(draft)) return setProblem(copy.contact.errors.address)
    setSaving(true)
    setProblem(undefined)
    const reply = contact
      ? await engine.request("renameContact", { tag: renamed.tag, name: draft })
      : await engine.request("renameL1Wallet", { address: renamed.address, name: draft })
    // iOS keeps a closed sheet up while it slides away, so Save stays off until it is gone.
    if (reply.ok) return onClose()
    setSaving(false)
    setProblem(
      reply.failure.code === "contact.nameTaken" ? copy.contact.errors.taken : reply.failure,
    )
  }

  return (
    <Sheet onClose={onClose}>
      <SheetHead title={words.title} subtitle={words.subtitle} onClose={onClose} />
      <View style={styles.field}>
        <Field
          pill
          label={copy.name}
          placeholder={words.placeholder}
          value={draft}
          onChangeText={(text) => {
            setDraft(text)
            if (error) setProblem(undefined)
          }}
          onSubmitEditing={() => void save()}
          autoFocus
          error={error}
        />
        {!error && (
          <Text variant="caption" tone="secondary">
            {words.blank}
          </Text>
        )}
      </View>
      {problem && typeof problem !== "string" && (
        <FailureMessage failure={problem} reports={engine.reports} />
      )}
      <Button
        title={saving ? copy.saving : copy.save}
        isDisabled={saving}
        onPress={() => void save()}
      />
    </Sheet>
  )
}

const styles = StyleSheet.create({ field: { gap: space[8] } })
