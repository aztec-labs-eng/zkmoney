const path = require("node:path")
const { getDefaultConfig } = require("expo/metro-config")
const { withStorybook } = require("@storybook/react-native/metro/withStorybook")

const storybook = process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true"

// The app's design system and design-core live in packages/design, outside the app. Metro watches
// that folder and resolves every package imported there from the app, so the app's one React and
// React Native serve the design system too.
const design = path.resolve(__dirname, "../design")
// The app imports wallet-features files as `@obsidion/wallet-features/<path>`, linked from
// packages/wallet-features. Its exports map names each file's TypeScript under the `source`
// condition, so Metro bundles the source, as wallet-features' Hermes check does, and the package
// needs no build. A file that imports another workspace package, such as core, needs that package
// watched too.
const walletFeatures = path.resolve(__dirname, "../wallet-features")
const config = getDefaultConfig(__dirname)
config.watchFolders = [...config.watchFolders, design, walletFeatures]
config.resolver.unstable_conditionNames = [...config.resolver.unstable_conditionNames, "source"]
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const fromDesign = context.originModulePath.startsWith(design + path.sep)
  const bare = !moduleName.startsWith(".") && !path.isAbsolute(moduleName)
  const origin =
    fromDesign && bare
      ? { ...context, originModulePath: path.join(__dirname, "index.ts") }
      : context
  return context.resolveRequest(origin, moduleName, platform)
}

// EXPO_PUBLIC_RN_SMOKE: Aztec's stack from local checkouts of labs (AZTEC_LABS_DIR) and the
// foundation (AZTEC_FOUNDATION_DIR), through withAztec.
function withSmoke(config) {
  const aztec = path.resolve(__dirname, "../../..")
  const labs = process.env.AZTEC_LABS_DIR ?? path.join(aztec, "aztec-node-test-rn-v6")
  const foundation = process.env.AZTEC_FOUNDATION_DIR ?? path.join(aztec, "aztec-packages-rn-parity")
  const labsModules = path.join(labs, "yarn-project/node_modules")
  const appEntry = path.join(__dirname, "index.ts")
  config.watchFolders = [
    ...config.watchFolders,
    path.join(labs, "yarn-project"),
    path.join(foundation, "native-packages"),
    path.join(foundation, "barretenberg/ts"),
    path.join(foundation, "ipc-runtime/ts"),
  ]
  // The app's node_modules first, so the linked packages share the app's react-native.
  config.resolver.nodeModulesPaths = [
    ...(config.resolver.nodeModulesPaths ?? []),
    path.join(__dirname, "node_modules"),
    labsModules,
  ]
  config.resolver.blockList = [
    ...[].concat(config.resolver.blockList ?? []),
    /\/native-packages\/.*\/(target|target-mac|build|build-mac|prebuilt)\//,
  ]
  const upstream = config.resolver.resolveRequest
  config.resolver.resolveRequest = (context, moduleName, platform) => {
    // From the app: bb.js's react-native build is the app's link, where labs' node_modules has the
    // published one, and op-sqlite's JavaScript must be the copy whose native module the app links.
    const fromApp = ["@aztec-foundation/bb.js", "@op-engineering/op-sqlite"].some(
      (pkg) => moduleName === pkg || moduleName.startsWith(`${pkg}/`),
    )
    const origin = fromApp ? { ...context, originModulePath: appEntry } : context
    return upstream(origin, moduleName, platform)
  }
  return require("@aztec-foundation/react-native/metro").withAztec(config)
}

// Storybook's overview shows each component's doc, so it reads the design system's `docs/*.md` as text.
if (storybook) {
  config.resolver.sourceExts.push("md")
  config.transformer.babelTransformerPath = require.resolve("./.rnstorybook/docsTransformer.js")
}

// Storybook's modules leave the bundle unless `pnpm storybook` started Metro.
const smoke = process.env.EXPO_PUBLIC_RN_SMOKE === "true"
module.exports = withStorybook(smoke ? withSmoke(config) : config, {
  enabled: storybook,
  configPath: path.join(__dirname, ".rnstorybook"),
})
