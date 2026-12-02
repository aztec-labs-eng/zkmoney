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

// Aztec's stack from local checkouts of labs (AZTEC_LABS_DIR) and the foundation
// (AZTEC_FOUNDATION_DIR), through withAztec, and the wallet engine from this repository's packages.
function withAztecStack(config) {
  const aztec = path.resolve(__dirname, "../../..")
  const labs = process.env.AZTEC_LABS_DIR ?? path.join(aztec, "aztec-node-test-rn-v6")
  const foundation = process.env.AZTEC_FOUNDATION_DIR ?? path.join(aztec, "aztec-packages-rn-parity")
  const labsModules = path.join(labs, "yarn-project/node_modules")
  const appEntry = path.join(__dirname, "index.ts")
  const repo = path.resolve(__dirname, "../..")
  config.watchFolders = [
    ...config.watchFolders,
    ...["mobile-engine", "core", "front-core", "sdk", "contracts", "config-client", "passkey-web"].map(
      (pkg) => path.join(repo, "packages", pkg),
    ),
    path.join(repo, "node_modules"),
    path.join(repo, "vendor/oxide/yarn-project"),
    // Oxide's refund circuits, which `pnpm --filter @obsidion/oxide-build build:refund-circuits` extracts.
    ...["frozen_deposits_refund", "frozen_notes_refund", "unprocessed_deposit_refund"].map((circuit) =>
      path.join(repo, "vendor/oxide/noir-projects", circuit, "target"),
    ),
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
  const labsOrigin = path.join(labs, "yarn-project/package.json")
  const engineOrigin = path.join(repo, "packages/mobile-engine/package.json")
  config.resolver.resolveRequest = (context, moduleName, platform) => {
    const named = (pkg) => moduleName === pkg || moduleName.startsWith(`${pkg}/`)
    // Node-only code the engine never runs, such as labs' L1 deploy scripts.
    if (require("node:module").isBuiltin(moduleName)) return { type: "empty" }
    // From the app: bb.js's react-native build is the app's link, where labs' node_modules has the
    // published one, and op-sqlite's JavaScript must be the copy whose native module the app links.
    if (named("@aztec-foundation/bb.js") || named("@op-engineering/op-sqlite"))
      return upstream({ ...context, originModulePath: appEntry }, moduleName, platform)
    // The engine's packages pin the published @aztec-labs release; the stack is labs' checkout.
    if (moduleName.startsWith("@aztec-labs/") && context.originModulePath.startsWith(repo + path.sep))
      return upstream({ ...context, originModulePath: labsOrigin }, moduleName, platform)
    // This repository's packages, built (`pnpm bootstrap`). The app's own pnpm root has none of
    // them, so its imports resolve as the engine's would.
    if (moduleName.startsWith("@obsidion/") && context.originModulePath.startsWith(__dirname + path.sep))
      return upstream({ ...context, originModulePath: engineOrigin }, moduleName, platform)
    return upstream(context, moduleName, platform)
  }
  const stack = require("@aztec-foundation/react-native/metro").withAztec(config)
  // Built-ins that Oxide's and labs' code calls at load, which withAztec leaves empty.
  const atLoad = {
    module: path.join(__dirname, "src/engine/nodeModule.js"),
    path: require.resolve("path-browserify"),
  }
  const stackResolve = stack.resolver.resolveRequest
  stack.resolver.resolveRequest = (context, moduleName, platform) => {
    const name = moduleName.replace(/^node:/, "")
    return Object.hasOwn(atLoad, name)
      ? { type: "sourceFile", filePath: atLoad[name] }
      : stackResolve(context, moduleName, platform)
  }
  return stack
}

// Storybook's overview shows each component's doc, so it reads the design system's `docs/*.md` as text.
if (storybook) {
  config.resolver.sourceExts.push("md")
  config.transformer.babelTransformerPath = require.resolve("./.rnstorybook/docsTransformer.js")
}

// Storybook's modules leave the bundle unless `pnpm storybook` started Metro.
module.exports = withStorybook(withAztecStack(config), {
  enabled: storybook,
  configPath: path.join(__dirname, ".rnstorybook"),
})
