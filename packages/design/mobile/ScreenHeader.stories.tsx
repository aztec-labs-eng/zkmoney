import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { Pill } from "./Pill"
import { ScreenHeader } from "./ScreenHeader"
import { TextButton } from "./TextButton"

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

export const WithActions: Story = {
  args: {
    title: "Activity",
    actions: [
      { icon: "download", label: "Export CSV", onPress: action("export") },
      { icon: "equalizer-line", label: "Filters", onPress: action("filters") },
    ],
  },
}

export const WithDot: Story = {
  args: {
    title: "Activity",
    actions: [
      { icon: "download", label: "Export CSV", onPress: action("export") },
      {
        icon: "equalizer-line",
        label: "Filters, 2 applied",
        dot: true,
        onPress: action("filters"),
      },
    ],
  },
}

export const WithCount: Story = {
  args: {
    title: "Notifications",
    children: (
      <>
        <Pill label="3 new" tone="brand" />
        <TextButton label="Clear all" onPress={action("clear")} />
      </>
    ),
  },
}
