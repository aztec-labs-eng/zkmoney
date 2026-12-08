import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { PageDots } from "./PageDots"

const meta = {
  title: "Navigation/PageDots",
  component: PageDots,
  args: { pages: ["Accounts", "Wallet", "Savings"], at: 0, onPage: action("page") },
} satisfies Meta<typeof PageDots>

export default meta
type Story = StoryObj<typeof meta>

export const First: Story = {}

export const Last: Story = { args: { at: 2 } }
