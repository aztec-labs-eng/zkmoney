import type { Meta, StoryObj } from "@storybook/react-vite"
import { AvatarStack } from "@obsidion/web-ds"

const meta = {
  title: "Avatars/AvatarStack",
  component: AvatarStack,
} satisfies Meta<typeof AvatarStack>

export default meta
type Story = StoryObj<typeof meta>

export const Three: Story = { args: { names: ["mina", "paul", "jo"] } }

export const Capped: Story = { args: { names: ["mina", "paul", "jo", "ada", "bo"] } }

export const One: Story = { args: { names: ["mina"] } }
