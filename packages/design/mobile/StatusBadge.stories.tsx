import type { Meta, StoryObj } from "@storybook/react-native"
import { StyleSheet, View } from "react-native"
import { StatusBadge, type BadgeTone } from "./StatusBadge"
import { space } from "./tokens"

const TONES: readonly [BadgeTone, string][] = [
  ["pending", "Pending"],
  ["awaitingClaim", "Unclaimed"],
  ["request", "You owe"],
  ["failed", "Failed"],
  ["cancelled", "Cancelled"],
  ["paid", "Claimed"],
]

const meta = {
  title: "Status & Feedback/StatusBadge",
  component: StatusBadge,
  args: { label: "Pending", tone: "pending" },
} satisfies Meta<typeof StatusBadge>

export default meta
type Story = StoryObj<typeof meta>

export const Pending: Story = {}

export const Failed: Story = { args: { label: "Failed", tone: "failed" } }

export const All: Story = {
  render: () => (
    <View style={styles.list}>
      {TONES.map(([tone, label]) => (
        <StatusBadge key={tone} label={label} tone={tone} />
      ))}
    </View>
  ),
}

const styles = StyleSheet.create({ list: { alignItems: "flex-start", gap: space[8] } })
