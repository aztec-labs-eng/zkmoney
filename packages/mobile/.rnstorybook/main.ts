import type { StorybookConfig } from "@storybook/react-native"

const main: StorybookConfig = {
  stories: ["./Overview.stories.tsx", "../../design/mobile/*.stories.tsx"],
  deviceAddons: ["@storybook/addon-ondevice-backgrounds", "@storybook/addon-ondevice-actions"],
}

export default main
