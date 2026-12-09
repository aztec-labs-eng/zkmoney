import type { Meta, StoryObj } from "@storybook/react-native"
import { BrandLockup } from "./BrandLockup"

const meta = {
  title: "Foundations/BrandLockup",
  component: BrandLockup,
} satisfies Meta<typeof BrandLockup>

export default meta
type Story = StoryObj<typeof meta>

export const Lockup: Story = {}
