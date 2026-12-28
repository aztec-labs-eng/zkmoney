import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { SettingsGroup } from "./SettingsGroup"

const meta = {
  title: "Rows & Lists/SettingsGroup",
  component: SettingsGroup,
  args: {
    title: "Theme",
    rows: [
      { kind: "choice", label: "System", checked: true, onPress: action("system") },
      { kind: "choice", label: "Light", checked: false, onPress: action("light") },
      { kind: "choice", label: "Dark", checked: false, onPress: action("dark") },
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

export const Page: Story = {
  args: {
    title: undefined,
    rows: [
      {
        kind: "page",
        label: "Account protection",
        icon: "shield-check",
        value: "Excellent",
        ink: "good",
        onPress: action("protection"),
      },
    ],
  },
}

export const Items: Story = {
  args: {
    title: "On this account",
    rows: [
      {
        kind: "item",
        label: "Passkey",
        icon: "key",
        detail: "iCloud Keychain · Works on any device",
      },
      {
        kind: "item",
        label: "Phone key",
        icon: "scan",
        detail: "This iPhone · Stopped working",
        dimmed: true,
      },
    ],
  },
}

export const ItemsWithBadges: Story = {
  args: {
    title: "On this account",
    rows: [
      {
        kind: "item",
        label: "Passkey",
        icon: "key",
        detail: "iCloud Keychain · Works on any device",
        badges: [{ label: "Logged in", tone: "paid", icon: "check" }],
      },
      {
        kind: "item",
        label: "Phone key",
        icon: "scan",
        detail: "This iPhone · Face ID",
        badges: [{ label: "Approves payments", tone: "cancelled" }],
      },
    ],
  },
}

export const ItemWithTwoBadges: Story = {
  args: {
    title: "On this account",
    rows: [
      {
        kind: "item",
        label: "Passkey",
        icon: "key",
        detail: "iCloud Keychain · Works on any device",
      },
      {
        kind: "item",
        label: "Phone key",
        icon: "scan",
        detail: "This iPhone · Face ID",
        badges: [
          { label: "Logged in", tone: "paid", icon: "check" },
          { label: "Approves payments", tone: "cancelled" },
        ],
      },
    ],
  },
}

export const ValuesAndLinks: Story = {
  args: {
    title: undefined,
    rows: [
      { kind: "value", label: "Network", value: "testnet" },
      { kind: "value", label: "Version", value: "0.1.1 (202611221459)" },
      { kind: "link", label: "FAQs", onPress: action("faqs") },
      { kind: "link", label: "Follow us on X", onPress: action("x") },
    ],
  },
}
