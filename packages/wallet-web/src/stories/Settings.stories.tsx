import type { Meta, StoryObj } from "@storybook/react"
import { Settings } from "src/components"
import { AccountProvider, UIConfigProvider } from "src/contexts"
import { AdvancedSettingsProvider } from "src/contexts/AdvancedSettingsContext"
import { PXEProvider } from "src/contexts"

const meta = {
  title: "Components/Settings",
  component: Settings,
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
  },
  decorators: [
    (Story) => (
      <div className="dark">
        <div className="min-h-[540px] relative bg-white dark:bg-gray-800 shadow-xl p-8">
          <div className="flex flex-col items-center space-y-6">
            <AdvancedSettingsProvider>
              <UIConfigProvider>
                <PXEProvider>
                  <AccountProvider>
                    <Story />
                  </AccountProvider>
                </PXEProvider>
              </UIConfigProvider>
            </AdvancedSettingsProvider>
          </div>
        </div>
      </div>
    ),
  ],
} satisfies Meta<typeof Settings>

export default meta
type Story = StoryObj<typeof meta>

// 1) Create and export at least one named story, like "Default"
export const Default: Story = {
  // 2) Optionally, define args or other properties
  // args: {
  //   // ...
  // },
}
