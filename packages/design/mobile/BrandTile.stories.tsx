import type { Meta, StoryObj } from "@storybook/react-native"
import { StyleSheet, View } from "react-native"
import { BrandTile } from "./BrandTile"

const meta = {
  title: "Foundations/BrandTile",
  component: BrandTile,
  decorators: [
    (Story) => (
      <View style={styles.center}>
        <Story />
      </View>
    ),
  ],
  args: { size: 120 },
} satisfies Meta<typeof BrandTile>

export default meta
type Story = StoryObj<typeof meta>

export const Tile: Story = {}

export const Small: Story = { args: { size: 44 } }

export const Starting: Story = { args: { track: ["now", "next", "next", "next"] } }

export const Asking: Story = { args: { track: ["done", "now", "next", "next"] } }

export const Waiting: Story = { args: { track: ["done", "done", "warn", "next"] } }

export const Failed: Story = { args: { track: ["done", "bad", "next", "next"] } }

export const LastStep: Story = { args: { track: ["done", "done", "done", "now"] } }

const styles = StyleSheet.create({ center: { alignItems: "center", paddingVertical: 24 } })
