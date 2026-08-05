import type { Meta, StoryObj } from "@storybook/react-vite"
import { ChoiceCardGroup } from "@obsidion/web-ds"
import { useState } from "react"

const meta = {
  title: "Forms/ChoiceCardGroup",
  component: ChoiceCardGroup,
} satisfies Meta<typeof ChoiceCardGroup>

export default meta
type Story = StoryObj<typeof meta>

function Interactive(props: Omit<Parameters<typeof ChoiceCardGroup>[0], "value" | "onChange">) {
  const [value, setValue] = useState<string | null>("self")
  return <ChoiceCardGroup {...props} value={value} onChange={setValue} />
}

export const TwoUpSubmission: Story = {
  args: { options: [], value: null, onChange: () => {} },
  render: () => (
    <Interactive
      columns={2}
      options={[
        {
          value: "self",
          title: "Self-submit",
          description: "Submit the transaction from your own wallet.",
          meta: "You pay gas",
        },
        {
          value: "relayer",
          title: "Relayer dispatch",
          description: "A relayer submits it and takes a tip from the amount.",
          meta: "Tip: 0.35 BOLD",
        },
      ]}
    />
  ),
}

export const Stacked: Story = {
  args: { options: [], value: null, onChange: () => {} },
  render: () => (
    <Interactive
      options={[
        { value: "self", title: "Sign in with passkey", icon: "fingerprint" },
        { value: "relayer", title: "Import master secret", icon: "qr-code" },
      ]}
    />
  ),
}

export const WithMeta: Story = {
  args: { options: [], value: null, onChange: () => {} },
  render: () => (
    <Interactive
      options={[
        {
          value: "self",
          title: "Back to L1",
          description: "Recover to your Ethereum address.",
          meta: "~2 min",
        },
        {
          value: "sweep",
          title: "Sweep forward",
          description: "Continue into the L2 as planned.",
          meta: "~5 min",
        },
      ]}
    />
  ),
}

export const WithDisabled: Story = {
  args: { options: [], value: null, onChange: () => {} },
  render: () => (
    <Interactive
      options={[
        { value: "self", title: "Claim on L2", description: "Available now." },
        {
          value: "topup",
          title: "Top up and sweep",
          description: "Needs a working FPC.",
          disabled: true,
        },
      ]}
    />
  ),
}
