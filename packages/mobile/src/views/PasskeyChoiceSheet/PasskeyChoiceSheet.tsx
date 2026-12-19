import { StyleSheet, View } from "react-native"
import { Disc, ListRow, Sheet, SheetHead, size, space } from "@obsidion/mobile-ds"
import { fill } from "../../logic/fill/fill"
import {
  isPhoneKey,
  type LogInChoice,
  type PasskeyChoice,
} from "../../logic/passkeyChoice/passkeyChoice"
import { phoneKeyIcon } from "../SecondKeySheet/SecondKeySheet"
import { copy } from "./PasskeyChoiceSheet.copy"

interface Props {
  tag: string
  choices: readonly LogInChoice[]
  /** Asks the phone for that passkey alone, or for the account's phone key with `phoneKey`. */
  onChoose(credentialId: string, phoneKey?: true): void
  onClose(): void
}

/**
 * Log in as a remembered account with several keys, passkeys or this phone's phone key: the person
 * picks the one to ask for.
 */
export function PasskeyChoiceSheet({ tag, choices, onChoose, onClose }: Props) {
  return (
    <Sheet onClose={onClose}>
      <SheetHead title={fill(copy.title, { tag })} subtitle={lead(choices)} />
      <PasskeyChoices choices={choices} onChoose={onChoose} />
    </Sheet>
  )
}

/** The sheet's lead: either passkey, or either key beside a phone key, or any of several. */
const lead = (choices: readonly LogInChoice[]) =>
  choices.length > 2 ? copy.lead.more : choices.some(isPhoneKey) ? copy.lead.twoKeys : copy.lead.two

/**
 * A remembered account's keys, one row each: its passkeys, the last used first, under the manager
 * each is saved in where the page named it, then this phone's phone key. A link's sheet lists them
 * too.
 */
export function PasskeyChoices({ choices, onChoose }: Omit<Props, "tag" | "onClose">) {
  return (
    <View style={styles.rows}>
      {choices.map((choice) =>
        isPhoneKey(choice) ? (
          <ListRow
            key={`${choice.credentialId}/phoneKey`}
            leading={
              <Disc icon={phoneKeyIcon(choice.phoneKey)} shape="tile" size={size.optionMark} />
            }
            title={copy.phoneKey}
            subtitle={copy.phoneKeyPlace[choice.phoneKey]}
            onPress={() => onChoose(choice.credentialId, true)}
          />
        ) : (
          <PasskeyRow key={choice.credentialId} choice={choice} onChoose={onChoose} />
        ),
      )}
    </View>
  )
}

function PasskeyRow({ choice, onChoose }: { choice: PasskeyChoice } & Pick<Props, "onChoose">) {
  return (
    <ListRow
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
  )
}

const styles = StyleSheet.create({ rows: { gap: space[8] } })
