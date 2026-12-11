import type { EngineSavingsLine } from "@obsidion/mobile-engine/protocol"
import { Linking, Pressable, View } from "react-native"
import {
  DetailRow,
  ListRow,
  opacity,
  Pill,
  radius,
  Sheet,
  SheetHead,
  space,
  Text,
  themedStyles,
} from "@obsidion/mobile-ds"
import { copy } from "../../logic/savings/vaultDetails.copy"
import { vaultFacts } from "../../logic/savings/vaultDetails"
import {
  MoveButtons,
  TermsFace,
  VaultFigure,
  VaultMark,
  vaultWords,
  type SavingsMoves,
} from "../SavingsScreen/SavingsScreen"
import { copy as savingsCopy } from "../SavingsScreen/SavingsScreen.copy"

interface Props {
  line: EngineSavingsLine
  /** How long a move confirmed now takes, which Move back names once it is read. */
  moveEta?: string
  /** The figure shows as dots, as the web wallet's eye hides it. */
  hidden: boolean
  /**
   * Savings is still reading this session's figures, so the figure shimmers as its row does and
   * both moves stay off, as on the Savings head.
   */
  incomplete: boolean
  /** Opens Add to Savings and Move to Wallet through this vault. Absent with no account open. */
  moves?: SavingsMoves
  onClose(): void
}

/**
 * A vault's details, the web's Vault details as Paper's P1 draws it: its coin, name, yearly rate
 * and figure, where its yield comes from, when money can move back, its risk and its terms, then
 * Add to Savings and Move to Wallet through it. Add hides on a vault that takes no money, and Move
 * to Wallet stays off while the vault holds nothing, as on the web. It holds no input, so it has
 * no close button.
 */
export function VaultDetailsSheet({ line, moveEta, hidden, incomplete, moves, onClose }: Props) {
  const styles = useStyles()
  const { name, rate, figure, spoken } = vaultWords(line, hidden, line.isNew && copy.new)
  const facts = vaultFacts(line, moveEta)
  return (
    <Sheet onClose={onClose}>
      <SheetHead title={copy.title} />
      <View style={styles.body}>
        <ListRow leading={<VaultMark line={line} />} accessibilityLabel={spoken}>
          <View style={styles.text}>
            <View style={styles.name}>
              <Text variant="label">{name}</Text>
              {line.isNew && <Pill tone="brand" label={copy.new} />}
            </View>
            {rate && (
              <Text variant="captionMed" tone="good">
                {rate}
              </Text>
            )}
          </View>
          <VaultFigure figure={figure} incomplete={incomplete} />
        </ListRow>
        {facts.length > 0 && (
          <View style={styles.facts}>
            {facts.map((fact) => (
              <View key={fact.label} style={styles.fact}>
                <DetailRow {...fact} />
                <View style={styles.rule} />
              </View>
            ))}
            <View style={styles.terms}>
              <Text tone="secondary">{savingsCopy.terms}</Text>
              <View style={styles.links}>
                {line.terms.map(({ label, url }) => (
                  <Pressable
                    key={url}
                    accessibilityRole="link"
                    hitSlop={space[8]}
                    onPress={() => void Linking.openURL(url)}
                    style={({ pressed }) => pressed && styles.pressed}
                  >
                    <TermsFace label={label} variant="bodyMed" />
                  </Pressable>
                ))}
              </View>
            </View>
          </View>
        )}
        {moves && (
          <MoveButtons
            moves={moves}
            add={line.open}
            outDisabled={!line.held}
            disabled={incomplete}
          />
        )}
      </View>
    </Sheet>
  )
}

const useStyles = themedStyles(({ color }) => ({
  body: { gap: space[16] },
  text: { flex: 1, gap: space[4] },
  name: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[8] },
  facts: {
    gap: space[12],
    padding: space[16],
    borderRadius: radius[16],
    backgroundColor: color.tile,
  },
  fact: { gap: space[12] },
  rule: { height: 1, backgroundColor: color.divider },
  terms: { flexDirection: "row", justifyContent: "space-between", gap: space[24] },
  links: {
    flexShrink: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: space[12],
  },
  pressed: { opacity: opacity.pressed },
}))
