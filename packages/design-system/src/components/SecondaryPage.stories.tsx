import type { Meta, StoryObj } from "@storybook/react-vite"
import { ContactRow, PrimaryGradientButton, SecondaryPage, avatarColors } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/SecondaryPage",
  component: SecondaryPage,
  decorators: [
    (Story) => <div style={{ display: "flex", flexDirection: "column" }}>{Story()}</div>,
  ],
  args: {
    title: "Send",
    back: { label: "Back", onClick: () => {} },
    width: "form",
    children: null,
  },
} satisfies Meta<typeof SecondaryPage>

export default meta
type Story = StoryObj<typeof meta>

/** A form page, as Send and New request: one centered column. */
export const Form: Story = {
  args: {
    title: "Send",
    width: "form",
    children: (
      <>
        <ContactRow tag="ada" name="Ada" colors={avatarColors("ada")} onClick={() => {}} />
        <ContactRow tag="bo" name="Bo" colors={avatarColors("bo")} onClick={() => {}} />
        <PrimaryGradientButton title="Continue" onClick={() => {}} />
      </>
    ),
  },
}

/** A page of several actions, as Deposit and Withdraw: the primary pages' column. */
export const Wide: Story = {
  args: {
    title: "Withdraw",
    width: "wide",
    children: (
      <>
        <ContactRow tag="ada" name="Ada" colors={avatarColors("ada")} onClick={() => {}} />
        <ContactRow tag="bo" name="Bo" colors={avatarColors("bo")} onClick={() => {}} />
      </>
    ),
  },
}
