import type { Meta, StoryObj } from "@storybook/react-native"
import { StyleSheet, View } from "react-native"
import { ActivityRowSkeleton } from "./ActivityRowSkeleton"
import { space } from "./tokens"

function List({ rows }: { rows: number }) {
  return (
    <View style={styles.list}>
      <ActivityRowSkeleton rows={rows} />
    </View>
  )
}

const meta = {
  title: "Rows & Lists/ActivityRowSkeleton",
  component: List,
  args: { rows: 3 },
} satisfies Meta<typeof List>

export default meta
type Story = StoryObj<typeof meta>

export const Home: Story = {}

export const Activity: Story = { args: { rows: 5 } }

const styles = StyleSheet.create({ list: { gap: space[8] } })
