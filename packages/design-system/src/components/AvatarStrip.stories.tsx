import type { Meta, StoryObj } from "@storybook/react-vite"
import { AvatarStrip, ContactAvatar } from "@obsidion/web-ds"

const meta = {
  title: "Avatars/AvatarStrip",
  component: AvatarStrip,
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof AvatarStrip>

export default meta
type Story = StoryObj<typeof meta>

const person = (tag: string) => ({
  id: tag,
  label: `@${tag}`,
  avatar: <ContactAvatar kind="friend" name={tag} size={56} />,
  onClick: () => {},
})
const wallet = (name: string) => ({
  id: name,
  label: name,
  avatar: <ContactAvatar kind="wallet" name={name} size={56} />,
  onClick: () => {},
})

/** New payment's Recent: friends and saved wallets. */
export const Recent: Story = {
  args: {
    ariaLabel: "Recent",
    items: [person("alex"), person("beaver"), wallet("Rainbow"), wallet("ether.fi Cash")],
  },
}

/** More people than fit: the strip scrolls sideways. */
export const Overflowing: Story = {
  args: {
    ariaLabel: "Recent",
    items: [
      "alex",
      "beaver",
      "cleo",
      "dora",
      "eli",
      "finn",
      "gus",
      "hana",
      "ivo",
      "juno",
      "kai",
    ].map(person),
  },
}
