import { View } from "react-native"
import { Text } from "./Text"
import { radius, size, space, type Palette } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/** How well an account survives losing a key. */
export type ProtectionLevel = "poor" | "good" | "excellent"

export interface ProtectionCardProps {
  level: ProtectionLevel
  /** Such as Account protection. */
  title: string
  /** The level's name, such as Good. */
  levelLabel: string
  /** One sentence on what the level means for this account. */
  children: string
}

const FILLED: Readonly<Record<ProtectionLevel, number>> = { poor: 1, good: 2, excellent: 3 }

/** Each level's color: red, gold or green, as on the web's card. */
export const protectionInk = {
  poor: "bad",
  good: "awaiting",
  excellent: "good",
} as const satisfies Record<ProtectionLevel, keyof Palette["color"]>

/**
 * The account's protection, as the web's card shows it open: its title with the level's name in the
 * level's color, a three-part bar the level fills, and one sentence on what the level means.
 */
export function ProtectionCard({ level, title, levelLabel, children }: ProtectionCardProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const ink = color[protectionInk[level]]
  return (
    <View
      style={styles.card}
      accessible
      accessibilityLabel={`${title}, ${levelLabel}. ${children}`}
    >
      <View style={styles.head}>
        <Text variant="captionBold" style={styles.title}>
          {title}
        </Text>
        <Text variant="captionBold" style={{ color: ink }}>
          {levelLabel}
        </Text>
      </View>
      <View style={styles.bar}>
        {[1, 2, 3].map((part) => (
          <View
            key={part}
            style={[styles.part, part <= FILLED[level] && { backgroundColor: ink }]}
          />
        ))}
      </View>
      <Text variant="caption" tone="secondary">
        {children}
      </Text>
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  card: {
    gap: space[12],
    padding: space[16],
    borderRadius: radius[16],
    backgroundColor: color.tile,
  },
  head: { flexDirection: "row", alignItems: "center", gap: space[8] },
  title: { flex: 1 },
  bar: { flexDirection: "row", gap: space[6] },
  part: {
    flex: 1,
    height: size.protectionBar,
    borderRadius: size.protectionBar / 2,
    backgroundColor: color.control,
  },
}))
