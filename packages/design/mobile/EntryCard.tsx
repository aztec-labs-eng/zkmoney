import { Pressable, View } from "react-native"
import { Card } from "./Card"
import { CountBadge } from "./CountBadge"
import { Disc } from "./Disc"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface EntryCardProps {
  icon: IconName
  title: string
  subtitle: string
  /** How many things wait on the page it opens. None shows no pill. */
  count?: number
  /** What a screen reader says for the count, such as "3 unclaimed paylinks". */
  countLabel?: string
  onPress(): void
}

/** The way in to a page of its own, on its own card, such as Requests over Activity's rows. */
export function EntryCard({ icon, title, subtitle, count, countLabel, onPress }: EntryCardProps) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <Card>
      <Pressable
        accessibilityRole="button"
        onPress={onPress}
        style={({ pressed }) => [styles.row, pressed && pressable.pressed]}
      >
        <Disc icon={icon} tone="control" size={size.rowMark} />
        <View style={styles.text}>
          <Text variant="label">{title}</Text>
          <Text variant="caption" tone="secondary">
            {subtitle}
          </Text>
        </View>
        <View style={styles.end}>
          {!!count && <CountBadge count={count} label={countLabel} />}
          <Icon name="chevron-right" size={16} color={color.textPrimary} />
        </View>
      </Pressable>
    </Card>
  )
}

const useStyles = themedStyles(() => ({
  row: { flexDirection: "row", alignItems: "center", gap: space[16], padding: space[16] },
  text: { flex: 1, gap: space[4] },
  end: { flexDirection: "row", alignItems: "center", gap: space[8] },
}))
