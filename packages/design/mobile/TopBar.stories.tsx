import type { Meta, StoryObj } from "@storybook/react-native"
import { useMemo, useState } from "react"
import { Animated } from "react-native"
import { action } from "storybook/actions"
import { RoundButton } from "./RoundButton"
import { SearchField } from "./SearchField"
import { TopBar } from "./TopBar"

function Bar({ offset }: { offset: number }) {
  const [query, setQuery] = useState("")
  const [focused, setFocused] = useState(false)
  const scroll = useMemo(() => new Animated.Value(offset), [offset])
  return (
    <TopBar scroll={scroll}>
      <SearchField
        value={query}
        onChangeText={setQuery}
        focused={focused}
        onFocusChange={setFocused}
        label="Search"
        placeholder="Search"
      />
      <RoundButton
        big
        tone="brand"
        icon="person"
        iconSize={24}
        label="Open menu"
        onPress={action("menu")}
      />
    </TopBar>
  )
}

const meta = {
  title: "Navigation/TopBar",
  component: Bar,
  parameters: { layout: "fullscreen" },
  args: { offset: 0 },
} satisfies Meta<typeof Bar>

export default meta
type Story = StoryObj<typeof meta>

export const Clear: Story = {}

export const Scrolling: Story = { args: { offset: 4 } }

export const Scrolled: Story = { args: { offset: 40 } }
