import type { Meta, StoryObj } from "@storybook/react-vite"
import { CountBadge, EntryTiles, MenuList, MenuListRow } from "@obsidion/web-ds"

const meta = {
  title: "Rows & Lists/EntryTiles",
  component: EntryTiles,
} satisfies Meta<typeof EntryTiles>

export default meta
type Story = StoryObj<typeof meta>

/** Wallet's Requests and Paylinks: the two-line Paylinks sets both tiles' height. */
export const RequestsAndPaylinks: Story = {
  args: {
    children: (
      <>
        <MenuList ariaLabel="Requests">
          <MenuListRow
            icon="arrow-up-down-line"
            title="Requests"
            subtitle="Ask for funds and see what is owed."
            value={<CountBadge count={5} />}
            wrap
            onClick={() => {}}
          />
        </MenuList>
        <MenuList ariaLabel="Paylinks">
          <MenuListRow
            icon="link"
            title="Paylinks"
            subtitle="Funds you sent by link, not claimed yet."
            value={<CountBadge count={1} />}
            wrap
            onClick={() => {}}
          />
        </MenuList>
      </>
    ),
  },
  render: (args) => (
    <div style={{ width: 820 }}>
      <EntryTiles {...args} />
    </div>
  ),
}
