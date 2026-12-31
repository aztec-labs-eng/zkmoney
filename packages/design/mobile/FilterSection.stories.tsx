import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { Chip } from "./Chip"
import { FilterSection } from "./FilterSection"

const meta = {
  title: "Navigation/FilterSection",
  component: FilterSection,
  args: {
    label: "Status",
    children: (
      <>
        <Chip outline label="Completed" active onPress={action("completed")} />
        <Chip outline label="In progress" active={false} onPress={action("inProgress")} />
        <Chip outline label="Failed" active={false} onPress={action("failed")} />
      </>
    ),
  },
} satisfies Meta<typeof FilterSection>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Nested: Story = { args: { label: "Vault", nested: true } }
