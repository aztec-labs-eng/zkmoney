import type { Meta, StoryObj } from "@storybook/react"
import { AccountProvider, AssetProvider } from "src/contexts"

import { NoteDiscovery } from "src/components/NoteDiscovery"

const meta = {
  title: "Components/NoteDiscovery",
  component: NoteDiscovery,
  parameters: {
    layout: "centered",
  },
  decorators: [
    (Story) => (
      <div className="dark">
        <div className="min-h-[540px] relative bg-white dark:bg-gray-800 shadow-xl p-8">
          <div className="flex flex-col items-center space-y-6">
            <AccountProvider>
              <AssetProvider>
                <Story />
              </AssetProvider>
            </AccountProvider>
          </div>
        </div>
      </div>
    ),
  ],
  tags: ["autodocs"],
} satisfies Meta<typeof NoteDiscovery>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}
