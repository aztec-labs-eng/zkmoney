import type { Meta, StoryObj } from "@storybook/react-vite"
import { QrShareCard } from "@obsidion/web-ds"

const tile = (
  <svg viewBox="0 0 21 21" width="100%" height="100%" aria-hidden="true">
    {Array.from({ length: 21 * 21 }, (_, i) =>
      (i * 7919) % 3 === 0 ? (
        <circle key={i} cx={(i % 21) + 0.5} cy={Math.floor(i / 21) + 0.5} r={0.44} fill="#141413" />
      ) : null,
    )}
  </svg>
)

const meta = {
  title: "Cards/QrShareCard",
  component: QrShareCard,
  args: {
    code: tile,
    title: "Scan or share",
    body: "Pay from zk.money or any Ethereum wallet",
    expandLabel: "Full screen",
    codeLabel: "Fill the screen with your code",
    onExpand: () => {},
  },
  decorators: [(Story) => <div style={{ width: 480, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof QrShareCard>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

/** While the code is made: the tile breathes and the controls wait. */
export const Pending: Story = { args: { code: undefined, pending: true } }

/** With a Share link beside "Full screen", as Split a bill. */
export const WithShare: Story = {
  args: { title: "Scan to pay a share", shareLabel: "Share", onShare: () => {} },
}

export const Phone: Story = {
  decorators: [(Story) => <div style={{ width: 370 }}>{Story()}</div>],
}
