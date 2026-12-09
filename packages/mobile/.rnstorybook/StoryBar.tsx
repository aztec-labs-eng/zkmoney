import { Pressable, StyleSheet, View } from "react-native"
import { storyNameFromExport, toId } from "storybook/internal/csf"
import {
  Icon,
  type IconName,
  opacity,
  radius,
  space,
  Text,
  themedStyles,
  usePalette,
} from "@obsidion/mobile-ds"
import { components, open, visited, type Overview } from "./catalog"
import * as overview from "./Overview.stories"

const { default: meta, ...overviewStories } = overview

/** The overview stories, which the bar leads back to. */
const overviews: Overview[] = Object.entries(overviewStories).map(([key, story]) => ({
  id: toId(meta.title, storyNameFromExport(key)),
  name: story.name ?? storyNameFromExport(key),
  group: story.args?.group,
}))

/**
 * The bar over a single story: back to the overview at its component, where it sits among the
 * component's stories, and the stories before and after it in the navigator.
 */
export function StoryBar({ storyId }: { storyId: string }) {
  const styles = useStyles()
  const { color } = usePalette()
  const stories = components().flatMap((entry) =>
    entry.variants.map((variant, index) => ({ entry, variant, index })),
  )
  const at = stories.findIndex(({ variant }) => variant.id === storyId)
  if (at === -1) return null
  const { entry, variant, index } = stories[at]
  const back = backTo(entry.group)
  return (
    <View style={styles.bar}>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`Back to ${back.name}`}
        hitSlop={space[8]}
        onPress={() => open(back.id, entry.title)}
        style={({ pressed }) => [styles.back, pressed && styles.pressed]}
      >
        <Icon name="chevron-left" size={16} color={color.textSecondary} />
        <Text variant="captionMed" tone="secondary" numberOfLines={1} style={styles.shrink}>
          {back.name}
        </Text>
      </Pressable>
      <View style={styles.where}>
        <Text variant="captionBold" numberOfLines={1}>
          {entry.name}
        </Text>
        <Text variant="fine" tone="muted" numberOfLines={1}>
          {variant.name} · {index + 1} of {entry.variants.length}
        </Text>
      </View>
      <Step icon="chevron-left" label="Previous story" to={stories[at - 1]?.variant.id} />
      <Step icon="chevron-right" label="Next story" to={stories[at + 1]?.variant.id} />
    </View>
  )
}

function Step({ icon, label, to }: { icon: IconName; label: string; to?: string }) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !to }}
      disabled={!to}
      hitSlop={space[4]}
      onPress={() => to && open(to)}
      style={({ pressed }) => [styles.step, !to && styles.off, pressed && styles.pressed]}
    >
      <Icon name={icon} size={18} color={color.textPrimary} />
    </Pressable>
  )
}

/** The overview the person came from when it shows this group, else the group's own overview. */
function backTo(group: string): Overview {
  const last = visited()
  if (last && (!last.group || last.group === group)) return last
  const own = overviews.find((overview) => overview.group === group)
  return own ?? overviews.find((overview) => !overview.group) ?? overviews[0]
}

const useStyles = themedStyles(({ color }) => ({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[8],
    paddingHorizontal: space[16],
    paddingVertical: space[8],
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: color.divider,
    backgroundColor: color.canvas,
  },
  back: { flexDirection: "row", alignItems: "center", gap: space[2], maxWidth: "35%" },
  shrink: { flexShrink: 1 },
  where: { flex: 1, alignItems: "center" },
  step: {
    alignItems: "center",
    justifyContent: "center",
    width: 36,
    height: 36,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.control,
    backgroundColor: color.tile,
  },
  off: { opacity: opacity.off },
  pressed: { opacity: opacity.pressed },
}))
