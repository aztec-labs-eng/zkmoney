import type { Meta, StoryObj } from "@storybook/react-vite"
import { ActionPill, PrivacyRating, TopNavIconButton } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/ActionPill",
  component: ActionPill,
} satisfies Meta<typeof ActionPill>

export default meta
type Story = StoryObj<typeof meta>

/** A phone contact's header: the trust ring and the more button (Figma 2643:55394). */
export const ContactActions: Story = {
  args: {
    children: (
      <>
        <PrivacyRating
          variant="pill"
          tones={["clear", "clear", "clear"]}
          label="Private"
          hideLabel
          ariaLabel="Private"
          onClick={() => {}}
        />
        <TopNavIconButton icon="more-line" ariaLabel="More" onClick={() => {}} />
      </>
    ),
  },
}
