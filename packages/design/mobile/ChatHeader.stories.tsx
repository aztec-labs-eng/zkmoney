import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { ChatHeader } from "./ChatHeader"

const meta = {
  title: "Navigation/ChatHeader",
  component: ChatHeader,
  args: {
    title: "Ada",
    subtitle: "@ada.zk.money",
    avatar: { name: "Ada", colorKey: "ada" },
    backLabel: "Back",
    onBack: action("back"),
    rename: { label: "Rename contact", onPress: action("rename") },
    remove: { label: "Delete contact", onPress: action("remove") },
  },
} satisfies Meta<typeof ChatHeader>

export default meta
type Story = StoryObj<typeof meta>

export const Saved: Story = {}

export const NotSaved: Story = {
  args: {
    title: "@bo",
    subtitle: ".zk.money",
    avatar: { name: "bo" },
    rename: undefined,
    remove: undefined,
  },
}
