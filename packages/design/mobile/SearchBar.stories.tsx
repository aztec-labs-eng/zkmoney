import type { Meta, StoryObj } from "@storybook/react-native"
import { View } from "react-native"
import { action } from "storybook/actions"
import { SearchBar } from "./SearchBar"

const meta = {
  title: "Navigation/SearchBar",
  component: SearchBar,
  args: {
    label: "Search people, activity and pages",
    placeholder: "Search or send",
    onPress: action("open"),
  },
  decorators: [
    (Story) => (
      <View style={{ flexDirection: "row" }}>
        <Story />
      </View>
    ),
  ],
} satisfies Meta<typeof SearchBar>

export default meta
type Story = StoryObj<typeof meta>

export const Bar: Story = {}

export const Disabled: Story = { args: { disabled: true } }
