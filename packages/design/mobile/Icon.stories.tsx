import type { Meta, StoryObj } from "@storybook/react-native"
import { StyleSheet, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { Text } from "./Text"
import { usePalette } from "./theme"
import { space } from "./tokens"

const NAMES: IconName[] = [
  "arrow-down",
  "arrow-down-left",
  "arrow-up-right",
  "arrow-line-right",
  "arrow-down-left-bold",
  "arrow-up-right-bold",
  "chevron-right",
  "chevron-left",
  "close",
  "x-bold",
  "circle-notch",
  "logout",
  "home",
  "search-field",
  "share-forward",
  "qr-code",
  "copy",
  "link",
  "history-clock",
  "person",
  "users",
  "check",
  "clock",
  "clock-outline",
  "arrow-down-circle",
  "share-box",
  "user-unfollow",
  "alert",
  "alert-line",
  "info",
  "key",
  "fingerprint",
  "hourglass",
  "scan",
  "chat-bubble",
]

/** An icon in the text color of the phone's appearance. */
function Inked({ name, size }: { name: IconName; size: number }) {
  const { color } = usePalette()
  return <Icon name={name} size={size} color={color.textPrimary} />
}

const meta = {
  title: "Foundations/Icon",
  component: Inked,
  args: { name: "arrow-up-right", size: 24 },
} satisfies Meta<typeof Inked>

export default meta
type Story = StoryObj<typeof meta>

export const One: Story = {}

export const All: Story = {
  render: () => (
    <View style={styles.grid}>
      {NAMES.map((name) => (
        <View key={name} style={styles.cell}>
          <Inked name={name} size={24} />
          <Text variant="fine" tone="secondary">
            {name}
          </Text>
        </View>
      ))}
    </View>
  ),
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space[16] },
  cell: { width: 88, alignItems: "center", gap: space[4] },
})
