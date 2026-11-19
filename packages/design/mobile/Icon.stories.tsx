import type { Meta, StoryObj } from "@storybook/react-native"
import { StyleSheet, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { Text } from "./Text"
import { color, space } from "./tokens"

const NAMES: IconName[] = [
  "arrow-down-left",
  "arrow-up-right",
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
  "check",
  "clock",
  "clock-outline",
  "arrow-down-circle",
  "share-box",
]

const meta = {
  title: "Foundations/Icon",
  component: Icon,
  args: { name: "arrow-up-right", size: 24, color: color.textPrimary },
} satisfies Meta<typeof Icon>

export default meta
type Story = StoryObj<typeof meta>

export const One: Story = {}

export const All: Story = {
  render: () => (
    <View style={styles.grid}>
      {NAMES.map((name) => (
        <View key={name} style={styles.cell}>
          <Icon name={name} size={24} color={color.textPrimary} />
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
