import type { Meta, StoryObj } from "@storybook/react-native"
import { ActivityRowSkeleton } from "./ActivityRowSkeleton"
import { RowGroup } from "./RowGroup"

function List({ rows }: { rows: number }) {
  return (
    <RowGroup>
      <ActivityRowSkeleton rows={rows} />
    </RowGroup>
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
