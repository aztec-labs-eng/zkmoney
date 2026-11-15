const path = require("node:path")
const { getDefaultConfig } = require("expo/metro-config")
const { withStorybook } = require("@storybook/react-native/metro/withStorybook")

// Storybook's modules leave the bundle unless `pnpm storybook` started Metro.
module.exports = withStorybook(getDefaultConfig(__dirname), {
  enabled: process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true",
  configPath: path.join(__dirname, ".rnstorybook"),
})
