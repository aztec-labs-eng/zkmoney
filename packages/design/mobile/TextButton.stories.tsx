import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { TextButton } from "./TextButton"

const meta = {
  title: "Buttons/TextButton",
  component: TextButton,
  args: { label: "MAX", onPress: action("press") },
} satisfies Meta<typeof TextButton>

export default meta
type Story = StoryObj<typeof meta>

export const Max: Story = {}

export const WithIcon: Story = { args: { label: "Change", icon: "chevron-down" } }

export const Brand: Story = { args: { label: "Pay", tone: "brand" } }

export const Link: Story = { args: { label: "Set custom amounts", tone: "link" } }

export const Disabled: Story = { args: { label: "Pay", tone: "brand", disabled: true } }
