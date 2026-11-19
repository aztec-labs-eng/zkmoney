import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { action } from "storybook/actions"
import { RoundButton } from "./RoundButton"
import { SearchField } from "./SearchField"
import { TopBar } from "./TopBar"

function Bar({ scrolled }: { scrolled: boolean }) {
  const [query, setQuery] = useState("")
  const [focused, setFocused] = useState(false)
  return (
    <TopBar scrolled={scrolled}>
      <SearchField
        value={query}
        onChangeText={setQuery}
        focused={focused}
        onFocusChange={setFocused}
        label="Search"
        placeholder="tag"
        suffix=".zk.money"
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
  args: { scrolled: false },
} satisfies Meta<typeof Bar>

export default meta
type Story = StoryObj<typeof meta>

export const Clear: Story = {}

export const Scrolled: Story = { args: { scrolled: true } }
