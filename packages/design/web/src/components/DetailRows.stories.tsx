import type { Meta, StoryObj } from "@storybook/react-vite"
import { DetailRows, Icon } from "@obsidion/web-ds"

const copyIcon = <Icon name="copy" size={16} color="var(--text-secondary)" />

const meta = {
  title: "Rows & Lists/DetailRows",
  component: DetailRows,
  args: {
    rows: [
      { label: "Name", value: "Joe Andrews", trailing: copyIcon },
      { label: "Account number", value: "31926819", trailing: copyIcon },
      { label: "Sort code", value: "60-16-13", trailing: copyIcon },
      { label: "Reference", value: "Dinner at Taberna", trailing: copyIcon },
    ],
  },
} satisfies Meta<typeof DetailRows>

export default meta
type Story = StoryObj<typeof meta>

/** A bank account's details, each with its copy button. */
export const Default: Story = {}
