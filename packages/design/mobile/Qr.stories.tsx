import type { Meta, StoryObj } from "@storybook/react-native"
import type { ReactNode } from "react"
import { View } from "react-native"
import { Qr } from "./Qr"
import { themedStyles } from "./theme"
import { radius, size } from "./tokens"

function Tile({ children }: { children: ReactNode }) {
  const styles = useStyles()
  return <View style={styles.tile}>{children}</View>
}

const meta = {
  title: "Payments/Qr",
  component: Qr,
  decorators: [
    (Story) => (
      <Tile>
        <Story />
      </Tile>
    ),
  ],
  args: { value: "https://zk.money/r/alice?amount=5", size: size.qr, label: "Your pay code" },
} satisfies Meta<typeof Qr>

export default meta
type Story = StoryObj<typeof meta>

export const Code: Story = {}

export const Busy: Story = { args: { busy: true } }

export const TooLong: Story = { args: { value: "x".repeat(4000) } }

const useStyles = themedStyles(({ color }) => ({
  tile: {
    alignSelf: "center",
    padding: 10,
    borderRadius: radius[12],
    backgroundColor: color.white,
  },
}))
