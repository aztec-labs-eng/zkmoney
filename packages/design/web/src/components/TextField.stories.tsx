import { useState } from "react"
import type { Meta, StoryObj } from "@storybook/react-vite"
import { TextField, type TextFieldProps } from "@obsidion/web-ds"

const meta = {
  title: "Forms/TextField",
  component: TextField,
} satisfies Meta<typeof TextField>

export default meta
type Story = StoryObj<typeof meta>

function Controlled(props: Omit<TextFieldProps, "value" | "onChange">) {
  const [value, setValue] = useState("")
  return <TextField {...props} value={value} onChange={setValue} style={{ width: 340 }} />
}

export const Email: Story = {
  args: { value: "", onChange: () => {} },
  render: () => (
    <Controlled label="Email" placeholder="example@email.com" type="email" inputMode="email" />
  ),
}

export const WithTrailingChip: Story = {
  args: { value: "", onChange: () => {} },
  render: () => (
    <Controlled
      label="Payment link"
      placeholder="Paste your link"
      trailing={
        <span
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: "#fff",
            background: "var(--surface-strong)",
            borderRadius: "var(--radius-full)",
            padding: "4px 12px",
            cursor: "pointer",
          }}
        >
          Paste
        </span>
      }
    />
  ),
}

export const ErrorState: Story = {
  args: {
    value: "not-an-email",
    onChange: () => {},
    label: "Email",
    error: "That doesn't look like an email address.",
    style: { width: 340 },
  },
}

export const TagWithSuffix: Story = {
  args: { value: "", onChange: () => {} },
  render: () => <Controlled label="@tag" placeholder="tag" suffix=".zk.money" />,
}

export const ValidAddress: Story = {
  args: { value: "", onChange: () => {} },
  render: function Render() {
    const [value, setValue] = useState("0x7b3E9c41aD02f8B5c6E1d7a9F04c3B8e2A61d9F0")
    return (
      <TextField
        label="Paste the address"
        value={value}
        onChange={setValue}
        onClear={() => setValue("")}
        valid={value.length === 42}
        style={{ width: 372 }}
      />
    )
  },
}

/** Any other text box takes the same focus ring by carrying `zkm-field-focus`; click into it. */
export const FocusOnAnyBox: Story = {
  args: { value: "", onChange: () => {} },
  render: () => (
    <div style={{ display: "grid", gap: 16, width: 340 }}>
      <Controlled label="TextField" placeholder="Note" />
      <textarea
        className="zkm-field-focus"
        placeholder="Any textarea or box"
        style={{
          minHeight: 96,
          padding: 16,
          border: "none",
          borderRadius: 12,
          outline: "none",
          background: "var(--surface-faint)",
          color: "var(--text-primary)",
        }}
      />
    </div>
  ),
}
