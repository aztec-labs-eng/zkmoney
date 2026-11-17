import type { Meta, StoryObj } from "@storybook/react-native"
import { NumberedStepRow } from "./NumberedStepRow"

const meta = {
  title: "Rows & Lists/NumberedStepRow",
  component: NumberedStepRow,
  args: {
    number: 1,
    title: "Set an amount, share the link",
    body: "Message, email or QR code. The funds wait in the link, privately.",
  },
} satisfies Meta<typeof NumberedStepRow>

export default meta
type Story = StoryObj<typeof meta>

export const Step: Story = {}
