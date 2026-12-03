import { Component, useEffect, useRef, useState, type ReactNode } from "react"
import {
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native"
import { SafeAreaInsetsContext } from "react-native-safe-area-context"
import { Icon, opacity, radius, space, Text, themedStyles, usePalette } from "@obsidion/mobile-ds"
import { components, open, takeFocus, visit, type Entry, type Variant } from "./catalog"

/** A story in an overview draws as if no notch or home indicator overlapped it. */
const noInsets = { top: 0, right: 0, bottom: 0, left: 0 }

/**
 * An overview: every story of one group's components, or of every group's, on one screen. Each
 * component shows under its name and its doc, and a story's name opens that story alone.
 */
export function Gallery({ group, id, name }: { group?: string; id: string; name: string }) {
  const styles = useStyles()
  const entries = components().filter((entry) => !group || entry.group === group)
  const scroll = useRef<ScrollView>(null)
  const offsets = useRef(new Map<string, number>())
  const [focus] = useState(takeFocus)
  const focused = useRef(false)
  const [width, setWidth] = useState(0)
  useEffect(() => visit({ id, name, group }), [id, name, group])

  const place = (key: string) => (event: LayoutChangeEvent) => {
    const { y } = event.nativeEvent.layout
    offsets.current.set(key, y)
    if (key !== focus || focused.current) return
    focused.current = true
    scroll.current?.scrollTo({ y, animated: false })
  }
  const jump = (key: string) => scroll.current?.scrollTo({ y: offsets.current.get(key) ?? 0 })

  const targets = group
    ? entries.map((entry) => ({ key: entry.title, label: entry.name }))
    : [...new Set(entries.map((entry) => entry.group))].map((name) => ({ key: name, label: name }))

  return (
    <View style={styles.screen}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.jumpBar}
        contentContainerStyle={styles.jumps}
      >
        {targets.map((target) => (
          <Pressable
            key={target.key}
            accessibilityRole="button"
            accessibilityLabel={`Jump to ${target.label}`}
            onPress={() => jump(target.key)}
            style={({ pressed }) => [styles.jump, pressed && styles.pressed]}
          >
            <Text variant="caption">{target.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <ScrollView
        ref={scroll}
        style={styles.screen}
        contentContainerStyle={styles.content}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      >
        <View style={styles.head}>
          <Text variant="title">{name}</Text>
          <Text variant="caption" tone="muted">
            {count(entries)}. Tap a story's name to open it alone.
          </Text>
        </View>
        {entries.flatMap((entry, index) => [
          !group && entry.group !== entries[index - 1]?.group && (
            <View key={entry.group} style={styles.group} onLayout={place(entry.group)}>
              <Text variant="nav">{entry.group}</Text>
              <Text variant="caption" tone="muted">
                {count(entries.filter((other) => other.group === entry.group))}
              </Text>
            </View>
          ),
          <Block key={entry.title} entry={entry} width={width} onLayout={place(entry.title)} />,
        ])}
      </ScrollView>
    </View>
  )
}

function count(entries: Entry[]) {
  const stories = entries.reduce((sum, entry) => sum + entry.variants.length, 0)
  return `${plural(entries.length, "component", "components")}, ${plural(
    stories,
    "story",
    "stories",
  )}`
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`
}

/** A component: its name, its doc, then each story under its name. */
function Block({
  entry,
  width,
  onLayout,
}: {
  entry: Entry
  /** The overview's width, which sizes the phone frames. */
  width: number
  onLayout(event: LayoutChangeEvent): void
}) {
  const styles = useStyles()
  const screens = entry.variants.filter((variant) => variant.fullscreen)
  const frame = (width - 2 * space[24] - space[12]) / 2
  return (
    <View style={styles.block} onLayout={onLayout}>
      <View style={styles.blockHead}>
        <Text variant="heading">{entry.name}</Text>
        <Text variant="fine" tone="muted">
          {plural(entry.variants.length, "story", "stories")}
        </Text>
      </View>
      {entry.doc.map((paragraph, index) => (
        <Paragraph key={index} text={paragraph} />
      ))}
      {entry.variants
        .filter((variant) => !variant.fullscreen)
        .map((variant) => (
          <View key={variant.id} style={styles.variant}>
            <Label variant={variant} />
            <View
              style={variant.background && [styles.tinted, { backgroundColor: variant.background }]}
            >
              <Draw variant={variant} />
            </View>
          </View>
        ))}
      {screens.length > 0 && frame > 0 && (
        <View style={styles.screens}>
          {screens.map((variant) => (
            <View key={variant.id} style={styles.variant}>
              <Label variant={variant} />
              <Screen variant={variant} width={frame} />
            </View>
          ))}
        </View>
      )}
    </View>
  )
}

/** A doc's paragraph, its `code` spans set apart. */
function Paragraph({ text }: { text: string }) {
  return (
    <Text variant="caption" tone="secondary">
      {text.split("`").map((part, index) =>
        index % 2 ? (
          <Text key={index} variant="captionMed">
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  )
}

/** A story's name, which opens the story alone. */
function Label({ variant }: { variant: Variant }) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`Open ${variant.name}`}
      hitSlop={space[8]}
      onPress={() => open(variant.id)}
      style={({ pressed }) => [styles.label, pressed && styles.pressed]}
    >
      <Text variant="captionMed" tone="secondary">
        {variant.name}
      </Text>
      <Icon name="chevron-right" size={12} color={color.textMuted} />
    </Pressable>
  )
}

/** A story that fills the screen, drawn on a whole phone screen and scaled down to a frame. */
function Screen({ variant, width }: { variant: Variant; width: number }) {
  const styles = useStyles()
  const { color } = usePalette()
  const phone = useWindowDimensions()
  const scale = width / phone.width
  return (
    <View
      style={[
        styles.frame,
        {
          width,
          height: phone.height * scale,
          backgroundColor: variant.background ?? color.canvas,
        },
      ]}
    >
      <View
        style={{
          width: phone.width,
          height: phone.height,
          transform: [{ scale }],
          transformOrigin: "top left",
        }}
      >
        <Draw variant={variant} />
      </View>
    </View>
  )
}

function Draw({ variant: { Story } }: { variant: Variant }) {
  return (
    <SafeAreaInsetsContext.Provider value={noInsets}>
      <Failsafe>
        <Story />
      </Failsafe>
    </SafeAreaInsetsContext.Provider>
  )
}

/** A story that throws shows its error in its place, and the rest of the overview still draws. */
class Failsafe extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <Text variant="caption" tone="bad">
        {this.state.error.message}
      </Text>
    )
  }
}

const useStyles = themedStyles(({ color }) => ({
  screen: { flex: 1 },
  jumpBar: {
    flexGrow: 0,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: color.divider,
  },
  jumps: { gap: space[8], paddingHorizontal: space[24], paddingVertical: space[12] },
  jump: {
    paddingHorizontal: space[12],
    paddingVertical: space[6],
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.control,
    backgroundColor: color.tile,
  },
  pressed: { opacity: opacity.pressed },
  content: { paddingHorizontal: space[24], paddingTop: space[24], paddingBottom: space[40] },
  head: { gap: space[4] },
  group: { marginTop: space[40], gap: space[2] },
  block: { marginTop: space[24], gap: space[12] },
  blockHead: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space[8],
    paddingTop: space[16],
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: color.divider,
  },
  variant: { gap: space[8], marginTop: space[8] },
  label: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: space[4] },
  tinted: { padding: space[16], borderRadius: radius[16] },
  screens: { flexDirection: "row", flexWrap: "wrap", columnGap: space[12] },
  frame: {
    overflow: "hidden",
    borderRadius: radius[16],
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.control,
  },
}))
