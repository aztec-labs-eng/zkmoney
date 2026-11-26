import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { ScreenHeader } from "./ScreenHeader"

const meta = {
  title: "Navigation/ScreenHeader",
  component: ScreenHeader,
  args: { title: "New request", backLabel: "Back", onBack: action("back") },
} satisfies Meta<typeof ScreenHeader>

export default meta
type Story = StoryObj<typeof meta>

export const Request: Story = {}

export const Closing: Story = {
  args: { title: "Scan QR code", backLabel: "Close scanner", closes: true },
}
