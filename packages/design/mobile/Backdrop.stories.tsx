import type { Meta, StoryObj } from "@storybook/react-native"
import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { Backdrop } from "./Backdrop"
import { Card } from "./Card"
import { Text } from "./Text"
import { useTheme } from "./theme"
import { palettes, radius, space, type Background } from "./tokens"

/** A piece of page under `background`, with a tile on it. */
function Page({ background, children }: { background: Background; children: ReactNode }) {
  const { color } = palettes[useTheme()][background]
  return (
    <View style={[styles.page, { backgroundColor: color.canvas }]}>
      {children}
      <Card padding={space[16]} style={{ backgroundColor: color.tile }}>
        <Text>A tile on the page</Text>
      </Card>
    </View>
  )
}

const meta = {
  title: "Backgrounds/Backdrop",
  component: Backdrop,
  args: { background: "film" },
  render: ({ background = "film" }) => (
    <Page background={background}>
      <Backdrop background={background} />
    </Page>
  ),
} satisfies Meta<typeof Backdrop>

export default meta
type Story = StoryObj<typeof meta>

export const Film: Story = {}

export const Fine: Story = { args: { background: "fine" } }

export const Flat: Story = { args: { background: "flat" } }

const styles = StyleSheet.create({
  page: {
    height: 200,
    justifyContent: "flex-end",
    padding: space[16],
    borderRadius: radius[16],
    overflow: "hidden",
  },
})
