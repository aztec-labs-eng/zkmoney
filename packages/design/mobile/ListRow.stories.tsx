import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { Announced } from "./Announced"
import { Disc } from "./Disc"
import { ListRow } from "./ListRow"
import { GradientSpinner } from "./Spinner"
import { size } from "./tokens"

const meta = {
  title: "Rows & Lists/ListRow",
  component: ListRow,
} satisfies Meta<typeof ListRow>

export default meta
type Story = StoryObj<typeof meta>

export const Option: Story = {
  args: {
    leading: <Disc icon="link" size={size.optionMark} />,
    title: "Send via paylink",
    subtitle: "Pay anyone via paylink. They'll need a zk.money account to claim.",
    onPress: action("press"),
  },
}

export const SetApart: Story = {
  args: {
    leading: <Disc icon="link" shape="tile" size={size.optionMark} />,
    title: "Not on zk.money?",
    subtitle: "Share a request link instead",
    dashed: true,
    onPress: action("press"),
  },
}

export const Found: Story = {
  args: {
    size: "large",
    leading: <Disc letter="a" size={size.avatar} tone="control" />,
    title: "@alice",
    subtitle: "zk.money",
    onPress: action("press"),
  },
}

export const NotAContact: Story = {
  args: {
    size: "large",
    leading: <Disc icon="user-follow" tone="control" size={size.avatar} />,
    title: "@ada",
    subtitle: "zk.money",
    aside: "Not a contact",
    onPress: action("press"),
  },
}

export const Setting: Story = {
  args: {
    size: "large",
    leading: <Disc icon="moon" tone="control" size={size.avatar} />,
    title: "Dark mode",
    toggle: { on: true, onChange: action("change") },
  },
}

export const NotFound: Story = {
  args: {
    size: "large",
    title: "No one found with @zorro",
    subtitle: "Check the spelling, since a @tag must match exactly.",
  },
}

export const LookingUp: Story = {
  args: { size: "large", leading: <GradientSpinner size={size.avatar} />, title: "Looking up…" },
}

export const Failed: Story = {
  args: {
    size: "large",
    children: <Announced tone="bad">The wallet is offline. Try again soon.</Announced>,
  },
}
