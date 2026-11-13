import type { Meta, StoryObj } from "@storybook/react-vite"
import { PageHeader, PillButton } from "@obsidion/web-ds"

const meta = {
  title: "Buttons/PillButton",
  component: PillButton,
} satisfies Meta<typeof PillButton>

export default meta
type Story = StoryObj<typeof meta>

export const WithIcon: Story = {
  args: { label: "Add contact", icon: "add-large-line", onClick: () => {} },
}

export const LabelOnly: Story = { args: { label: "Edit", onClick: () => {} } }

/** As a page header's trailing action. */
export const InPageHeader: Story = {
  args: WithIcon.args,
  render: (args) => (
    <div style={{ width: 820, maxWidth: "100%" }}>
      <PageHeader title="Contacts" trailing={<PillButton {...args} />} />
    </div>
  ),
}
