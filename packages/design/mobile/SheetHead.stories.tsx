import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { Chip } from "./Chip"
import { Disc } from "./Disc"
import { SheetHead } from "./SheetHead"

const meta = {
  title: "Sheets & Modals/SheetHead",
  component: SheetHead,
  parameters: { backgrounds: { default: "sheet" } },
  args: { title: "Send via paylink", mark: <Disc icon="link" />, onClose: action("close") },
} satisfies Meta<typeof SheetHead>

export default meta
type Story = StoryObj<typeof meta>

export const Amount: Story = {}

export const Review: Story = { args: { onBack: action("back") } }

export const ToTag: Story = {
  args: {
    title: "Send",
    subtitle: "To @alice",
    mark: <Disc letter="a" tone="control" />,
  },
}

export const MarkOpens: Story = {
  args: {
    title: "Received",
    subtitle: "@alice",
    mark: <Disc letter="a" tone="control" />,
    markAction: { label: "Open @alice", onPress: action("open contact") },
  },
}

export const WithAction: Story = {
  args: {
    title: "Add money",
    mark: undefined,
    onBack: action("back"),
    action: <Chip label="Connect wallet" active={false} onPress={action("connect")} />,
  },
}
