const path = require("node:path")
const { getDefaultConfig } = require("expo/metro-config")
const { withStorybook } = require("@storybook/react-native/metro/withStorybook")

const storybook = process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true"
const config = getDefaultConfig(__dirname)

// Storybook's overview shows each component's doc, so it reads `src/ds/docs/*.md` as text.
if (storybook) {
  config.resolver.sourceExts.push("md")
  config.transformer.babelTransformerPath = require.resolve("./.rnstorybook/docsTransformer.js")
}

// Storybook's modules leave the bundle unless `pnpm storybook` started Metro.
module.exports = withStorybook(config, {
  enabled: storybook,
  configPath: path.join(__dirname, ".rnstorybook"),
})
