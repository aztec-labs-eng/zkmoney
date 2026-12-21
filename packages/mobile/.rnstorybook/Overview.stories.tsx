import type { Meta, StoryObj } from "@storybook/react-native"
import { Gallery } from "./Gallery"

/**
 * The overviews: every story of the design system at a glance, then one gallery per group. A story's
 * name in an overview opens that story alone.
 */
const meta = {
  title: "Overview",
  parameters: { layout: "fullscreen" },
  render: ({ group }, { id, name }) => <Gallery group={group} id={id} name={name} />,
} satisfies Meta<{ group?: string }>

export default meta
type Story = StoryObj<typeof meta>

/** Storybook opens on it. */
export const AllComponents: Story = { name: "All components" }

export const Foundations: Story = { args: { group: "Foundations" } }

export const Buttons: Story = { args: { group: "Buttons" } }

export const Avatars: Story = { args: { group: "Avatars" } }

export const StatusAndFeedback: Story = {
  name: "Status & Feedback",
  args: { group: "Status & Feedback" },
}

export const RowsAndLists: Story = { name: "Rows & Lists", args: { group: "Rows & Lists" } }

export const Navigation: Story = { args: { group: "Navigation" } }

export const Payments: Story = { args: { group: "Payments" } }

export const SheetsAndModals: Story = {
  name: "Sheets & Modals",
  args: { group: "Sheets & Modals" },
}

export const Backgrounds: Story = { args: { group: "Backgrounds" } }
