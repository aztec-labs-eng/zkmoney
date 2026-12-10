import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { View } from "react-native"
import { Avatar } from "./Avatar"
import { Disc } from "./Disc"
import { Menu } from "./Menu"
import { space } from "./tokens"

const meta = {
  title: "Rows & Lists/Menu",
  component: Menu,
  args: {
    label: "Open menu",
    actions: [
      { icon: "gearshape", label: "Settings", onPress: action("Settings") },
      {
        icon: "rectangle.portrait.and.arrow.right",
        label: "Log out",
        destructive: true,
        onPress: action("Log out"),
      },
    ],
    children: <Avatar name="maya" size={40} />,
  },
} satisfies Meta<typeof Menu>

export default meta
type Story = StoryObj<typeof meta>

export const Account: Story = {}

export const Glass: Story = {
  args: { glass: true, children: <Avatar name="maya" size={40} glass /> },
}

export const Demo: Story = {
  args: {
    actions: [
      { icon: "gearshape", label: "Settings", onPress: action("Settings") },
      {
        icon: "rectangle.portrait.and.arrow.right",
        label: "Leave the demo",
        onPress: action("Leave the demo"),
      },
    ],
  },
}

export const Choice: Story = {
  args: {
    label: "Change vault",
    actions: [
      {
        label: "Sky Savings Rate",
        detail: "3.8% a year",
        selected: true,
        onPress: action("Sky Savings Rate"),
      },
      {
        label: "Steakhouse Prime on Morpho",
        detail: "2.9% a year",
        selected: false,
        onPress: action("Steakhouse Prime on Morpho"),
      },
    ],
    children: (
      <View style={{ padding: space[10] }}>
        <Disc icon="chevron-down" size={28} tone="control" />
      </View>
    ),
  },
}
