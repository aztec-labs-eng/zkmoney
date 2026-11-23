import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { SettingsGroup } from "./SettingsGroup"

const meta = {
  title: "Rows & Lists/SettingsGroup",
  component: SettingsGroup,
  args: {
    title: "Background",
    rows: [
      { kind: "choice", label: "Flat", checked: false, onPress: action("flat") },
      { kind: "choice", label: "Film", checked: true, onPress: action("film") },
      { kind: "choice", label: "Fine", checked: false, onPress: action("fine") },
    ],
  },
} satisfies Meta<typeof SettingsGroup>

export default meta
type Story = StoryObj<typeof meta>

export const Choice: Story = {}

export const Switch: Story = {
  args: {
    title: undefined,
    rows: [{ kind: "switch", label: "Hide balance", on: true, onChange: action("hide") }],
  },
}

export const ValuesAndLinks: Story = {
  args: {
    title: undefined,
    rows: [
      { kind: "value", label: "Network", value: "testnet" },
      { kind: "value", label: "Version", value: "0.0.1 (202611221459)" },
      { kind: "link", label: "FAQs", onPress: action("faqs") },
      { kind: "link", label: "Follow us on X", onPress: action("x") },
    ],
  },
}
