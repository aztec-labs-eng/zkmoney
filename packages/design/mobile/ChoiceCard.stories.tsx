import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { View } from "react-native"
import { ChoiceCard } from "./ChoiceCard"
import { Text } from "./Text"
import { space } from "./tokens"

function Pair({ disabled }: { disabled?: boolean }) {
  const [picked, setPicked] = useState("fast")
  return (
    <View accessibilityRole="radiogroup" style={{ flexDirection: "row", gap: space[8] }}>
      <ChoiceCard
        title="Fast"
        checked={picked === "fast"}
        disabled={disabled}
        onPress={() => setPicked("fast")}
      >
        <Text variant="caption" tone="secondary">
          3 min once confirmed
        </Text>
        <Text variant="caption" tone="secondary">
          $0.50 tip
        </Text>
      </ChoiceCard>
      <ChoiceCard
        title="Standard"
        checked={picked === "standard"}
        onPress={() => setPicked("standard")}
      >
        <Text variant="caption" tone="secondary">
          40 min once confirmed
        </Text>
      </ChoiceCard>
    </View>
  )
}

const meta = {
  title: "Payments/ChoiceCard",
  component: ChoiceCard,
  render: () => <Pair />,
  args: { title: "Fast", checked: true, onPress: () => {} },
} satisfies Meta<typeof ChoiceCard>

export default meta
type Story = StoryObj<typeof meta>

export const SideBySide: Story = {}

export const OneDisabled: Story = { render: () => <Pair disabled /> }
