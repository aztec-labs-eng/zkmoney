import type { Meta, StoryObj } from "@storybook/react-native"
import { View } from "react-native"
import { action } from "storybook/actions"
import { ShortcutTile } from "./ShortcutTile"
import { space } from "./tokens"

const meta = {
  title: "Buttons/ShortcutTile",
  component: ShortcutTile,
  args: { icon: "arrow-up-right-bold", label: "Send", onPress: action("press") },
  decorators: [
    (Story) => (
      <View style={{ flexDirection: "row", gap: space[8] }}>
        <Story />
      </View>
    ),
  ],
} satisfies Meta<typeof ShortcutTile>

export default meta
type Story = StoryObj<typeof meta>

export const Alone: Story = {
  decorators: [
    (Story) => (
      <View style={{ width: 112 }}>
        <Story />
      </View>
    ),
  ],
}

export const Row: Story = {
  render: () => (
    <>
      <ShortcutTile icon="arrow-up-right-bold" label="Send" onPress={action("send")} />
      <ShortcutTile icon="arrow-down-left-bold" label="Receive" onPress={action("receive")} />
      <ShortcutTile icon="qr-code" label="Scan" onPress={action("scan")} />
    </>
  ),
}
