import type { Meta, StoryObj } from "@storybook/react-native"
import { StyleSheet, View } from "react-native"
import { Qr } from "./Qr"
import { color, radius, size } from "./tokens"

const meta = {
  title: "Payments/Qr",
  component: Qr,
  decorators: [
    (Story) => (
      <View style={styles.tile}>
        <Story />
      </View>
    ),
  ],
  args: { value: "https://zk.money/r/alice?amount=5", size: size.qr, label: "Your pay code" },
} satisfies Meta<typeof Qr>

export default meta
type Story = StoryObj<typeof meta>

export const Code: Story = {}

export const Busy: Story = { args: { busy: true } }

export const TooLong: Story = { args: { value: "x".repeat(4000) } }

const styles = StyleSheet.create({
  tile: {
    alignSelf: "center",
    padding: 10,
    borderRadius: radius[12],
    backgroundColor: color.white,
  },
})
