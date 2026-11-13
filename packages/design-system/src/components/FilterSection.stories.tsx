import { useState } from "react"
import type { Meta, StoryObj } from "@storybook/react-vite"
import { FilterChips, FilterSection } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/FilterSection",
  component: FilterSection,
  decorators: [(Story) => <div style={{ width: 298 }}>{Story()}</div>],
} satisfies Meta<typeof FilterSection>

export default meta
type Story = StoryObj<typeof meta>

/** Account with Vault nested under it, as when Savings is chosen. */
export const Nested: Story = {
  args: { label: "Account", children: null },
  render: (args) => {
    const [account, setAccount] = useState<string | undefined>("savings")
    const [vault, setVault] = useState("all")
    return (
      <FilterSection {...args}>
        <FilterChips
          variant="outline"
          allowDeselect
          options={[
            { value: "wallet", label: "Wallet" },
            { value: "savings", label: "Savings" },
          ]}
          value={account}
          onChange={setAccount}
        />
        <FilterSection label="Vault" nested>
          <FilterChips
            variant="outline"
            options={[
              { value: "all", label: "All vaults" },
              { value: "usds", label: "USDS" },
              { value: "susde", label: "sUSDe" },
            ]}
            value={vault}
            onChange={setVault}
          />
        </FilterSection>
      </FilterSection>
    )
  },
}
