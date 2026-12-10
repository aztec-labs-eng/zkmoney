import type { EngineSavingsLine } from "@obsidion/mobile-engine/protocol"
import { useState } from "react"
import { View } from "react-native"
import {
  GroupLabel,
  ListRow,
  radius,
  space,
  Text,
  TextButton,
  themedStyles,
  usePalette,
  useSheetEnd,
} from "@obsidion/mobile-ds"
import { fill } from "../../logic/fill/fill"
import { VaultMark } from "../SavingsScreen/SavingsScreen"
import { copy as savingsCopy } from "../SavingsScreen/SavingsScreen.copy"
import { copy } from "./VaultPicker.copy"

/**
 * The vault a move goes through, with the others it can go through under Change, as the web's move
 * sheet offers them. Each shows its name and its yearly rate, so the person sees what they pick.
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
  const { color } = usePalette()
  const [choosing, setChoosing] = useState(false)
  // The list opens under the vault, so the sheet scrolls to show it above the keyboard.
  const toEnd = useSheetEnd()
  return (
    <View style={styles.picker}>
      <GroupLabel>{copy.vault}</GroupLabel>
      <ListRow leading={<VaultMark line={vault} size={DISC} />}>
        <VaultFace line={vault} spoken />
        <TextButton
          label={copy.change}
          icon={choosing ? "chevron-up" : "chevron-down"}
          onPress={() => setChoosing((open) => !open)}
        />
      </ListRow>
      {choosing && (
        <View style={[styles.list, { backgroundColor: color.tile }]} onLayout={toEnd}>
          {vaults
            .filter(({ id }) => id !== vault.id)
            .map((line) => (
              <ListRow
                key={line.id}
                size="large"
                leading={<VaultMark line={line} size={LIST_DISC} />}
                accessibilityLabel={spokenWords(line)}
                onPress={() => {
                  onPick(line.id)
                  setChoosing(false)
                }}
              >
                <VaultFace line={line} />
              </ListRow>
            ))}
        </View>
      )}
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

/** What VoiceOver and TalkBack say for a vault. */
const spokenWords = (line: EngineSavingsLine) => {
  const { name, rate } = words(line)
  return [name, rate].filter(Boolean).join(", ")
}

/** A vault's words. `spoken` reads them as one, where no row around them does. */
function VaultFace({ line, spoken = false }: { line: EngineSavingsLine; spoken?: boolean }) {
  const styles = useStyles()
  const { name, rate } = words(line)
  return (
    <View
      style={styles.text}
      accessible={spoken}
      accessibilityLabel={spoken ? spokenWords(line) : undefined}
    >
      <Text variant="label">{name}</Text>
      {rate && (
        <Text variant="captionMed" tone="good">
          {rate}
        </Text>
      )}
    </View>
  )
}

/** The vault's mark, as Savings draws it, and in the list of the others. */
const DISC = 40
const LIST_DISC = 32

const useStyles = themedStyles(() => ({
  picker: { gap: space[8] },
  text: { flex: 1, gap: space[2] },
  list: { borderRadius: radius[16], paddingHorizontal: space[8] },
}))
