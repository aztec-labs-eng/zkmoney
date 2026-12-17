import type { Meta, StoryObj } from "@storybook/react-vite"
import { InfoBox } from "@obsidion/web-ds"

const meta = {
  title: "Sheets & Modals/InfoBox",
  component: InfoBox,
  decorators: [
    (Story) => (
      <div
        style={{ width: 372, padding: 24, borderRadius: 24, background: "var(--surface-sheet)" }}
      >
        {Story()}
      </div>
    ),
  ],
} satisfies Meta<typeof InfoBox>

export default meta
type Story = StoryObj<typeof meta>

export const OldLinks: Story = {
  args: {
    title: "Old request links will stop working",
    children: "Once your backup is set up, create new ones.",
  },
}

/** `tone="alert"`: something didn't work, as when a backup is refused at sign-up. */
export const Alert: Story = {
  args: {
    tone: "alert",
    title: "Your backup landed in Apple Passwords",
    children: "That's where your sign-up passkey already is. Pick somewhere else.",
  },
}

/** B6: a hint with no title, under the keys it names. */
export const Untitled: Story = {
  args: {
    children:
      "When your browser asks, pick your Apple Passwords passkey, not the new security key.",
  },
}

export const QuickCleanup: Story = {
  args: {
    title: "Quick cleanup",
    children:
      "There's now a passkey on your security key that isn't linked to this account. You can delete it in the key's settings.",
  },
}

export const ValidAddress: Story = {
  args: {
    tone: "success",
    title: "Valid address",
    children: "This is a valid Ethereum address. Give it a name to save it.",
  },
}

/** `icon` and `action`: a note about something still to happen, with the one thing to do about it. */
export const WithAction: Story = {
  args: {
    icon: "clock-outline",
    children: "Waiting for @ada to confirm",
    action: { title: "Remind", onClick: () => {} },
  },
}
