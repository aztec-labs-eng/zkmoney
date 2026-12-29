import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { View } from "react-native"
import { Disc } from "./Disc"
import { PickRow } from "./PickRow"
import { TextButton } from "./TextButton"
import { size, space } from "./tokens"

function NameList() {
  const [picked, setPicked] = useState<string>()
  return (
    <View accessibilityRole="radiogroup" style={{ gap: space[8] }}>
      {["Bo", "Sam"].map((name) => (
        <PickRow
          key={name}
          name={name}
          value="$31.00"
          checked={picked === name}
          onPick={() => setPicked(name)}
        />
      ))}
      <PickRow name="Ada" detail="ada.zk.money" value="Paid" />
    </View>
  )
}

const meta = {
  title: "Rows & Lists/PickRow",
  component: PickRow,
  render: () => <NameList />,
  args: { name: "Bo", value: "$31.00" },
} satisfies Meta<typeof PickRow>

export default meta
type Story = StoryObj<typeof meta>

export const Names: Story = {}

export const Places: Story = {
  render: () => (
    <View style={{ gap: space[8] }}>
      <PickRow
        name="$24.00"
        leading={<Disc icon="link" tone="control" size={size.pickMark} />}
        action={<TextButton label="Pay" tone="brand" onPress={() => {}} />}
      />
      <PickRow
        name="$24.00"
        leading={<Disc icon="link" tone="control" size={size.pickMark} />}
        value="Paid"
      />
    </View>
  ),
}
