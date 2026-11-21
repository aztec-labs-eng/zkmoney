import type { Meta, StoryObj } from "@storybook/react-native"
import { View } from "react-native"
import { action } from "storybook/actions"
import { Button } from "./Button"
import { Dialog } from "./Dialog"
import { ProgressBar } from "./ProgressBar"
import { Text } from "./Text"
import { space } from "./tokens"

const meta = {
  title: "Sheets & Modals/Dialog",
  component: Dialog,
  parameters: { layout: "fullscreen" },
  args: {
    title: "No wallet for this passkey",
    onClose: action("close"),
    children: (
      <>
        <Text tone="secondary">Try the passkey you signed up with.</Text>
        <View style={{ gap: space[12] }}>
          <Button title="Try again" onPress={action("try again")} />
          <Button buttonStyle="secondary" title="Log in as @maya" onPress={action("log in")} />
        </View>
      </>
    ),
  },
} satisfies Meta<typeof Dialog>

export default meta
type Story = StoryObj<typeof meta>

export const Failed: Story = {}

export const Waiting: Story = {
  args: {
    title: "Checking your passkey",
    busy: true,
    aside: "0:24",
    onClose: undefined,
    children: (
      <>
        <Text tone="secondary">The network is slow to answer. Still trying.</Text>
        <ProgressBar value={0.3} tone="warn" />
      </>
    ),
  },
}

export const Progress: Story = {
  args: {
    title: "We found your account",
    onClose: undefined,
    children: (
      <View style={{ gap: space[8] }}>
        <ProgressBar value={0.75} indeterminate />
        <Text variant="caption" tone="secondary">
          Reading your balance and activity
        </Text>
      </View>
    ),
  },
}
