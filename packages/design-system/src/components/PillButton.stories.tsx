import type { Meta, StoryObj } from "@storybook/react-vite"
import { PageHeader, PillButton } from "@obsidion/web-ds"

const meta = {
  title: "Buttons/PillButton",
  component: PillButton,
} satisfies Meta<typeof PillButton>

export default meta
type Story = StoryObj<typeof meta>

export const ViewAll: Story = {
  args: { label: "View all", trailingIcon: "arrow-right-s-line", onClick: () => {} },
}

export const LeadingIcon: Story = {
  args: { label: "New request", icon: "add-large-line", onClick: () => {} },
}

export const Plain: Story = { args: { label: "Add contact", onClick: () => {} } }

export const IconOnly: Story = {
  args: { label: "Export CSV", icon: "download", iconOnly: true, onClick: () => {} },
}

/** The larger capsule at the end of a page title. */
export const PageAction: Story = {
  args: { label: "Add contact", trailingIcon: "add-large-line", size: "md", onClick: () => {} },
  render: (args) => (
    <div style={{ width: 820, maxWidth: "100%" }}>
      <PageHeader title="Contacts" trailing={<PillButton {...args} />} />
    </div>
  ),
}

/** The Filters trigger over Activity, counting the filters applied. */
export const FiltersWithCount: Story = {
  args: {
    label: "Filters",
    icon: "equalizer-line",
    size: "control",
    count: 3,
    ariaLabel: "Filters, 3 applied",
    ariaHasPopup: "dialog",
    ariaExpanded: false,
    onClick: () => {},
  },
}

/** The brand tone beside a neutral pill, as a request row's View and Decline. */
export const Brand: Story = {
  args: { label: "View", size: "md", tone: "brand", onClick: () => {} },
  render: (args) => (
    <div style={{ display: "flex", gap: 8 }}>
      <PillButton label="Decline" size="md" onClick={() => {}} />
      <PillButton {...args} />
    </div>
  ),
}

/** A page's main pair: the 48px capsule, brand and neutral. */
export const Large: Story = {
  args: { label: "New payment", size: "lg", tone: "brand", onClick: () => {} },
}

export const LargeNeutral: Story = {
  args: { label: "Add funds", size: "lg", onClick: () => {} },
}

/** No capsule, as the "View all" under a list. */
export const Ghost: Story = {
  args: { label: "View all", tone: "ghost", trailingIcon: "arrow-right-s-line", onClick: () => {} },
}
