import type { Meta, StoryObj } from "@storybook/react-vite"
import { LogoTile } from "@obsidion/web-ds"

const LOGO =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#5A78FF"/><circle cx="16" cy="16" r="7" fill="#fff"/></svg>',
  )

const meta = {
  title: "Avatars/LogoTile",
  component: LogoTile,
  args: { name: "Revolut" },
} satisfies Meta<typeof LogoTile>

export default meta
type Story = StoryObj<typeof meta>

/** An app with a logo, as a way to pay. */
export const Logo: Story = { args: { src: LOGO } }

/** An app with no logo shows its initial. */
export const Initial: Story = {}
