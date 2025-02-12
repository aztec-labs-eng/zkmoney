import type { Meta, StoryObj } from "@storybook/react"
import { Login } from "src/components"
import { PXEProvider } from "src/contexts"
const meta = {
  title: "Popups/Login",
  component: Login,
  parameters: {
    layout: "centered",
  },
  decorators: [
    (Story) => (
      <div className="dark">
        <div className="min-h-[540px] relative bg-white dark:bg-gray-800 shadow-xl p-8">
          <div className="flex flex-col items-center space-y-6">
            <PXEProvider>
              <Story />
            </PXEProvider>
          </div>
        </div>
      </div>
    ),
  ],
  tags: ["autodocs"],
} satisfies Meta<typeof Login>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: {
    handleLogin: async () => {},
  },
}
