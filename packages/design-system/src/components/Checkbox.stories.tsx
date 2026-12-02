import type { Meta, StoryObj } from "@storybook/react-vite"
import { useState } from "react"
import { Checkbox } from "@obsidion/web-ds"

const meta = {
  title: "Buttons/Checkbox",
  component: Checkbox,
} satisfies Meta<typeof Checkbox>

export default meta
type Story = StoryObj<typeof meta>

/** Uncontrolled host so the box flips on tap; args.checked seeds it. */
const InteractiveCheckbox = ({ checked, label }: { checked: boolean; label: string }) => {
  const [on, setOn] = useState(checked)
  return <Checkbox checked={on} onChange={setOn} label={label} />
}

export const Checked: Story = {
  args: { checked: true, label: "Bank transfer", onChange: () => {} },
  render: (args) => <InteractiveCheckbox checked={args.checked} label={args.label} />,
}

export const Unchecked: Story = {
  args: { checked: false, label: "Bank transfer", onChange: () => {} },
  render: (args) => <InteractiveCheckbox checked={args.checked} label={args.label} />,
}
