import { StyleSheet, View } from "react-native"
import { Disc, ListRow, Sheet, SheetHead, size, space } from "@obsidion/mobile-ds"
import { fill } from "../../logic/fill/fill"
import type { PasskeyChoice } from "../../logic/passkeyChoice/passkeyChoice"
import { copy } from "./PasskeyChoiceSheet.copy"

interface Props {
  tag: string
  choices: readonly PasskeyChoice[]
  /** Asks the phone for that passkey alone. */
  onChoose(credentialId: string): void
  onClose(): void
}

/** Log in as a remembered account with several passkeys: the person picks the one to ask for. */
export function PasskeyChoiceSheet({ tag, choices, onChoose, onClose }: Props) {
  return (
    <Sheet onClose={onClose}>
      <SheetHead
        title={fill(copy.title, { tag })}
        subtitle={choices.length > 2 ? copy.lead.more : copy.lead.two}
      />
      <PasskeyChoices choices={choices} onChoose={onChoose} />
    </Sheet>
  )
}

/**
 * A remembered account's passkeys, one row each, the last used first, under the manager each is
 * saved in where the page named it. A link's sheet lists them too.
 */
export function PasskeyChoices({ choices, onChoose }: Omit<Props, "tag" | "onClose">) {
  return (
    <View style={styles.rows}>
      {choices.map((choice) => (
        <ListRow
          key={choice.credentialId}
          leading={<Disc icon="key" shape="tile" size={size.optionMark} />}
          title={
            choice.number
              ? fill(copy.numbered, { number: String(choice.number) })
              : copy.role[choice.role]
          }
          subtitle={choice.manager ?? (choice.securityKey ? copy.securityKey : undefined)}
          aside={choice.lastUsed ? copy.lastUsed : undefined}
          onPress={() => onChoose(choice.credentialId)}
        />
      ))}
    </View>
  )
}

const styles = StyleSheet.create({ rows: { gap: space[8] } })
