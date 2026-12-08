import type { Meta, StoryObj } from "@storybook/react-vite"
import { KeyStatusRow, SheetCard } from "@zkmoney/design-system"

const meta = {
  title: "Sheets & Modals/KeyStatusRow",
  component: KeyStatusRow,
  decorators: [
    (Story) => (
      <div
        style={{ width: 372, padding: 24, borderRadius: 24, background: "var(--surface-sheet)" }}
      >
        <SheetCard label="On this account">{Story()}</SheetCard>
      </div>
    ),
  ],
} satisfies Meta<typeof KeyStatusRow>

export default meta
type Story = StoryObj<typeof meta>

export const Added: Story = {
  args: { name: "Sign-up passkey", detail: "This Mac · Apple Passwords", status: "added" },
}

export const Missing: Story = {
  args: { name: "Backup passkey", detail: "Not added", status: "missing" },
}

/** A missing key on a sheet whose hero already warns. */
export const Unmarked: Story = {
  args: { name: "Backup passkey", detail: "Not added" },
}

/** B6: the backup being added sits on a security key. */
export const SecurityKey: Story = {
  args: { name: "Backup security key", detail: "Saved just now", icon: "security-key" },
}

/** A slot still to fill, with its own way to fill it, as the passkey-ready list's backup. */
export const EmptyWithAdd: Story = {
  args: {
    name: "Backup passkey",
    detail: "Free now during setup.\nAdding it later has a fee.",
    status: "empty",
    action: { label: "Add", onClick: () => {} },
  },
}

/** A key with nothing on record beyond its role. */
export const NoDetail: Story = {
  args: { name: "Backup passkey", status: "added" },
}

export const BothKeys: Story = {
  args: Added.args,
  render: () => (
    <>
      <KeyStatusRow {...Added.args} />
      <KeyStatusRow
        name="Backup passkey"
        detail="Your phone · Google Password Manager"
        status="added"
      />
    </>
  ),
}
