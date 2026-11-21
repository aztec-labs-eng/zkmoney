import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { Button } from "./Button"
import { Text } from "./Text"
import { Viewfinder } from "./Viewfinder"

const meta = {
  title: "Payments/Viewfinder",
  component: Viewfinder,
  args: { corners: true },
} satisfies Meta<typeof Viewfinder>

export default meta
type Story = StoryObj<typeof meta>

export const Scanning: Story = {}

export const CameraOff: Story = {
  args: {
    corners: false,
    cover: [
      <Text key="title" variant="heading" align="center">
        Camera access is off
      </Text>,
      <Text key="line" tone="secondary" align="center">
        Allow camera access to scan a code. You can also paste one below.
      </Text>,
      <Button key="allow" buttonStyle="secondary" title="Allow camera" onPress={action("allow")} />,
    ],
  },
}
