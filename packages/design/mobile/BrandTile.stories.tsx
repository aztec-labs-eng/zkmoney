import type { Meta, StoryObj } from "@storybook/react-native"
import { BrandTile } from "./BrandTile"
import { size } from "./tokens"

const meta = {
  title: "Foundations/BrandTile",
  component: BrandTile,
  args: { size: size.iconButton },
} satisfies Meta<typeof BrandTile>

export default meta
type Story = StoryObj<typeof meta>

/** On a first launch, it stands in the top bar where the account's avatar goes. */
export const TopBar: Story = {}

export const SheetMark: Story = { args: { size: 56 } }

/** The welcome screen's, which carries the launch screen's tile on. */
export const Welcome: Story = { args: { size: size.launchTile } }

/** Welcome back's: the remembered account's initial on the tile's corner. */
export const WelcomeBack: Story = { args: { size: size.launchTile, account: "maya-ortiz" } }

/** A blocked app's: the wallet didn't start. */
export const Blocked: Story = {
  args: { size: size.launchTile, badge: { tone: "warn", icon: "hourglass-line" } },
}

/** A screen that stopped working. */
export const Stopped: Story = {
  args: { size: size.launchTile, badge: { tone: "bad", icon: "alert-circle" } },
}

/** An update the app needs. */
export const Update: Story = {
  args: { size: size.launchTile, badge: { tone: "pending", icon: "arrow-circle-up" } },
}
