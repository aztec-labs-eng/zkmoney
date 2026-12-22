import type { Meta, StoryObj } from "@storybook/react-vite"
import { SheetHead, TopNavIconButton } from "@obsidion/web-ds"

const meta = {
  title: "Sheets & Modals/SheetHead",
  component: SheetHead,
  decorators: [(Story) => <div style={{ width: 412 }}>{Story()}</div>],
} satisfies Meta<typeof SheetHead>

export default meta
type Story = StoryObj<typeof meta>

const back = <TopNavIconButton icon="arrow-left" ariaLabel="Back" onClick={() => {}} />
const close = <TopNavIconButton icon="x" ariaLabel="Close" onClick={() => {}} />

export const Centered: Story = { args: { title: "Move money", back, close } }

export const LongTitle: Story = {
  args: { title: "Move money from your Savings into your Wallet", back, close },
}

export const CloseOnly: Story = { args: { title: "Vault details", close } }

export const Start: Story = {
  args: { title: "Choose a network and coin", back, close, align: "start" },
}
