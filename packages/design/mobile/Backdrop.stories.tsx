import type { Meta, StoryObj } from "@storybook/react-native"
import { StyleSheet, View } from "react-native"
import { Backdrop } from "./Backdrop"
import { Card } from "./Card"
import { Text } from "./Text"
import { usePalette } from "./theme"
import { radius, space } from "./tokens"

/** A piece of page with its grain, and a tile on it. */
function Page() {
  const { color } = usePalette()
  return (
    <View style={[styles.page, { backgroundColor: color.canvas }]}>
      <Backdrop />
      <Card padding={space[16]}>
        <Text>A tile on the page</Text>
      </Card>
    </View>
  )
}

const meta = {
  title: "Backgrounds/Backdrop",
  component: Backdrop,
  render: () => <Page />,
} satisfies Meta<typeof Backdrop>

export default meta
type Story = StoryObj<typeof meta>

export const Film: Story = {}

const styles = StyleSheet.create({
  page: {
    height: 200,
    justifyContent: "flex-end",
    padding: space[16],
    borderRadius: radius[16],
    overflow: "hidden",
  },
})
