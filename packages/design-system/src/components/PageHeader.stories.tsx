import { useState } from "react"
import type { Meta, StoryObj } from "@storybook/react-vite"
import { PageHeader } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/PageHeader",
  component: PageHeader,
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof PageHeader>

export default meta
type Story = StoryObj<typeof meta>

export const TitleOnly: Story = { args: { title: "Payments" } }

export const WithBalanceToggle: Story = {
  args: { title: "Portfolio" },
  render: () => {
    const [hidden, setHidden] = useState(false)
    return (
      <PageHeader
        title="Portfolio"
        currency="USD"
        hideBalance={{
          hidden,
          onToggle: () => setHidden(!hidden),
          label: hidden ? "Show balance" : "Hide balance",
        }}
      />
    )
  },
}

export const Hidden: Story = {
  args: {
    title: "Portfolio",
    currency: "USD",
    hideBalance: { hidden: true, onToggle: () => {}, label: "Show balance" },
  },
}

export const WithBack: Story = {
  args: { title: "New request", back: { label: "Back", onClick: () => {} } },
}
