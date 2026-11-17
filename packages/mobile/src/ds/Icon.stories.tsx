import type { Meta, StoryObj } from "@storybook/react-native"
import { StyleSheet, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { Text } from "./Text"
import { color, space } from "./tokens"

const NAMES: IconName[] = [
  "arrow-down",
  "arrow-left",
  "chevron-right",
  "chevron-left",
  "send",
  "menu",
  "x",
  "close",
  "logout",
  "home",
  "search-field",
  "share-forward",
  "qr-code",
  "payments-arrows",
  "copy",
  "link",
  "check",
  "clock",
  "clock-outline",
  "arrow-down-circle",
  "history-clock",
  "share-box",
]

const meta = {
  title: "Foundations/Icon",
  component: Icon,
  args: { name: "send", size: 24, color: color.textPrimary },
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
