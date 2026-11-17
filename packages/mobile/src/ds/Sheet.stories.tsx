import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { Button } from "./Button"
import { DetailRows } from "./DetailRows"
import { Disc } from "./Disc"
import { Sheet } from "./Sheet"
import { SheetHead } from "./SheetHead"

function Review({ onClose }: { onClose(): void }) {
  return (
    <Sheet onClose={onClose}>
      <SheetHead
        title="Send via paylink"
        mark={<Disc icon="link" />}
        onBack={onClose}
        onClose={onClose}
      />
      <DetailRows
        rows={[
          ["Amount", "$5.00"],
          ["Fee", "Free"],
          ["Expiry", "30 days"],
        ]}
      />
      <Button title="Create paylink" onPress={onClose} />
    </Sheet>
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
