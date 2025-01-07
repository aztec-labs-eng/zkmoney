import type { Meta, StoryObj } from '@storybook/react';
import { Settings } from 'src/components';

const meta = {
  title: 'components/Settings',
  component: Settings,
  // This component will have an automatically generated Autodocs entry: https://storybook.js.org/docs/writing-docs/autodocs
  tags: ['autodocs'],
  parameters: {
    // More on how to position stories at: https://storybook.js.org/docs/configure/story-layout
    layout: 'fullscreen',
  },
  decorators: [
    (Story) => (
      <div className="dark">
        <div className="min-h-[540px] relative bg-white dark:bg-gray-800 shadow-xl p-8">
          <div className="flex flex-col items-center space-y-6">
            <Story />
          </div>
        </div>
      </div>
    ),
  ],
} satisfies Meta<typeof Settings>;

export default meta;
type Story = StoryObj<typeof meta>;


