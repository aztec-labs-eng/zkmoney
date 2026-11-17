const path = require("node:path")
const { getDefaultConfig } = require("expo/metro-config")
const { withStorybook } = require("@storybook/react-native/metro/withStorybook")

const storybook = process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true"

// The app's design system and design-core live in packages/design, outside the app. Metro watches
// that folder and resolves every package imported there from the app, so the app's one React and
// React Native serve the design system too.
const design = path.resolve(__dirname, "../design")
const config = getDefaultConfig(__dirname)
config.watchFolders = [...config.watchFolders, design]
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const fromDesign = context.originModulePath.startsWith(design + path.sep)
  const bare = !moduleName.startsWith(".") && !path.isAbsolute(moduleName)
  const origin =
    fromDesign && bare
      ? { ...context, originModulePath: path.join(__dirname, "index.ts") }
      : context
  return context.resolveRequest(origin, moduleName, platform)
}

// Storybook's overview shows each component's doc, so it reads the design system's `docs/*.md` as text.
if (storybook) {
  config.resolver.sourceExts.push("md")
  config.transformer.babelTransformerPath = require.resolve("./.rnstorybook/docsTransformer.js")
}

// Storybook's modules leave the bundle unless `pnpm storybook` started Metro.
module.exports = withStorybook(config, {
  enabled: storybook,
  configPath: path.join(__dirname, ".rnstorybook"),
})
