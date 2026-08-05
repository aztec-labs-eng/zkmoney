import type { Meta, StoryObj } from "@storybook/react-vite"
import { Modal, PrimaryGradientButton, SettingsRow, TextField } from "@obsidion/web-ds"
import { useState } from "react"

const meta = {
  title: "Sheets & Modals/Modal",
  component: Modal,
} satisfies Meta<typeof Modal>

export default meta
type Story = StoryObj<typeof meta>

export const Basic: Story = {
  args: {
    open: true,
    onClose: () => {},
    children: (
      <span style={{ color: "var(--text-secondary)" }}>Anything renders inside the card.</span>
    ),
  },
}

export const WithTitle: Story = {
  args: {
    open: true,
    onClose: () => {},
    title: "Endpoint overrides",
    children: (
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-16)" }}>
        <TextFieldDemo />
        <PrimaryGradientButton title="Save" onClick={() => {}} />
      </div>
    ),
  },
}

export const Wide: Story = {
  args: {
    open: true,
    onClose: () => {},
    title: "Pick a network",
    width: 720,
    children: (
      <div style={{ display: "flex", flexDirection: "column" }}>
        <SettingsRow label="v6 (current)" onClick={() => {}} />
        <SettingsRow label="v5 (frozen 3 Mar)" onClick={() => {}} />
      </div>
    ),
  },
}

export const NoCloseButton: Story = {
  args: {
    open: true,
    onClose: () => {},
    hideClose: true,
    children: (
      <span style={{ color: "var(--text-secondary)" }}>
        No close button; clicking the backdrop still closes.
      </span>
    ),
  },
}

function TextFieldDemo() {
  const [value, setValue] = useState("https://rpc.example.org")
  return <TextField label="L1 RPC" value={value} onChange={setValue} />
}
