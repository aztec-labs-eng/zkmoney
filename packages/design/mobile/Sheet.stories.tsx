import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { action } from "storybook/actions"
import { AmountField } from "./AmountField"
import { Button } from "./Button"
import { DetailRows } from "./DetailRows"
import { Disc } from "./Disc"
import { Sheet } from "./Sheet"
import { SheetHead } from "./SheetHead"

function Review({ onClose, typing }: { onClose(): void; typing?: boolean }) {
  const [open, setOpen] = useState(false)
  const [amount, setAmount] = useState("")
  const close = () => {
    onClose()
    setOpen(false)
  }
  return (
    <>
      <Button title="Open the sheet" onPress={() => setOpen(true)} />
      <Sheet.Presence>
        {open && (
          <Sheet onClose={close}>
            <SheetHead
              title="Send via paylink"
              mark={<Disc icon="link" />}
              onBack={close}
              onClose={close}
            />
            {typing ? (
              <AmountField
                label="Amount"
                value={amount}
                onChangeText={setAmount}
                autoFocus
                note="Available: $4,820.15"
              />
            ) : (
              <DetailRows
                rows={[
                  ["Amount", "$5.00"],
                  ["Fee", "Free"],
                  ["Expiry", "30 days"],
                ]}
              />
            )}
            <Button title="Create paylink" onPress={close} />
          </Sheet>
        )}
      </Sheet.Presence>
    </>
  )
}

const meta = {
  title: "Sheets & Modals/Sheet",
  component: Review,
  parameters: { layout: "fullscreen" },
  args: { onClose: action("close") },
} satisfies Meta<typeof Review>

export default meta
type Story = StoryObj<typeof meta>

export const PaylinkReview: Story = {}

export const PaylinkAmount: Story = { args: { typing: true } }
