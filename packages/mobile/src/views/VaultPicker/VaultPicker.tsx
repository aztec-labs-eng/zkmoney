import type { EngineSavingsLine } from "@obsidion/mobile-engine/protocol"
import { View } from "react-native"
import { Disc, GroupLabel, ListRow, Menu, space, Text, themedStyles } from "@obsidion/mobile-ds"
import { fill } from "../../logic/fill/fill"
import { VaultMark } from "../SavingsScreen/SavingsScreen"
import { copy as savingsCopy } from "../SavingsScreen/SavingsScreen.copy"
import { copy } from "./VaultPicker.copy"

/**
 * The vault a move goes through, and under its round button the system's menu of every vault it can
 * go through, as the web's move sheet offers them, with the picked one marked. Each shows its name
 * and its yearly rate, so the person sees what they pick. The menu floats over the sheet, so
 * nothing in it moves.
 */
export function VaultPicker({
  vaults,
  vault,
  onPick,
}: {
  vaults: readonly EngineSavingsLine[]
  vault: EngineSavingsLine
  onPick(id: string): void
}) {
  const styles = useStyles()
  return (
    <View style={styles.picker}>
      <GroupLabel>{copy.vault}</GroupLabel>
      <ListRow leading={<VaultMark line={vault} size={DISC} />}>
        <VaultWords vaults={vaults} vault={vault} />
        <View style={styles.change}>
          <Menu
            label={copy.changeSpoken}
            actions={vaults.map((line) => {
              const { name, rate } = words(line)
              return {
                label: name,
                ...(rate && { detail: rate }),
                selected: line.id === vault.id,
                onPress: () => onPick(line.id),
              }
            })}
          >
            <View style={styles.reach}>
              <Disc icon="chevron-down" size={CHANGE} tone="control" />
            </View>
          </Menu>
        </View>
      </ListRow>
    </View>
  )
}

/** A vault's name and its yearly rate, as Savings words them. */
function words(line: EngineSavingsLine) {
  return {
    name: line.name ?? savingsCopy.unnamed,
    rate: line.rateText && fill(savingsCopy.yearly, { rate: line.rateText }),
  }
}

/**
 * The picked vault's words, which VoiceOver and TalkBack read as one. Every choice's words share
 * one place, the others unseen, so the row is as tall as the tallest and a pick moves nothing.
 */
function VaultWords({
  vaults,
  vault,
}: {
  vaults: readonly EngineSavingsLine[]
  vault: EngineSavingsLine
}) {
  const styles = useStyles()
  return (
    <View style={styles.words}>
      {vaults.map((line) => {
        const shown = line.id === vault.id
        const { name, rate } = words(line)
        return (
          <View
            key={line.id}
            style={[styles.choice, !shown && styles.unseen]}
            accessible={shown}
            accessibilityLabel={shown ? [name, rate].filter(Boolean).join(", ") : undefined}
            accessibilityElementsHidden={!shown}
            importantForAccessibility={shown ? "yes" : "no-hide-descendants"}
          >
            <Text variant="label">{name}</Text>
            {rate && (
              <Text variant="captionMed" tone="good">
                {rate}
              </Text>
            )}
          </View>
        )
      })}
    </View>
  )
}

/** The vault's mark, as Savings draws it. */
const DISC = 40
/** The menu button's face, which its reach takes to 48 points. */
const CHANGE = 28

const useStyles = themedStyles(() => ({
  picker: { gap: space[8] },
  // Each choice spans the row and gives its width back, so all of them overlap.
  words: { flex: 1, flexDirection: "row" },
  choice: { width: "100%", marginRight: "-100%", justifyContent: "center", gap: space[2] },
  unseen: { opacity: 0 },
  // A menu answers taps on its face alone, so the button's face takes in its reach, and gives the
  // room back to the row.
  change: { margin: -space[10] },
  reach: { padding: space[10] },
}))
