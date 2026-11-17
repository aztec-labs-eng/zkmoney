import type { Meta, StoryObj } from "@storybook/react-native"
import { StyleSheet, View } from "react-native"
import { action } from "storybook/actions"
import { IdentityChip } from "./IdentityChip"

const meta = {
  title: "Navigation/IdentityChip",
  component: IdentityChip,
  decorators: [
    (Story) => (
      <View style={styles.row}>
        <Story />
      </View>
    ),
  ],
  args: {
    name: "@alice",
    domain: ".zk.money",
    codeLabel: "Receive code",
    nameLabel: "Home, @alice.zk.money",
    onCode: action("code"),
    onName: action("name"),
  },
} satisfies Meta<typeof IdentityChip>

export default meta
type Story = StoryObj<typeof meta>

export const Named: Story = {}

export const NoName: Story = { args: { name: "0x1a2b3c4d…", domain: "no name yet" } }

export const Off: Story = { args: { disabled: true } }

const styles = StyleSheet.create({ row: { flexDirection: "row" } })
