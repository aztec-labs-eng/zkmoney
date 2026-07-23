// Custom Babel plugin to transform import.meta
const importMetaPlugin = () => ({
  name: "transform-import-meta",
  visitor: {
    MetaProperty(path) {
      if (path.node.meta.name === "import" && path.node.property.name === "meta") {
        // Replace import.meta with a global object
        path.replaceWithSourceString(
          '(typeof globalThis !== "undefined" ? globalThis : global).__importMeta || {}',
        )
      }
    },
    MemberExpression(path) {
      if (
        path.node.object.type === "MetaProperty" &&
        path.node.object.meta.name === "import" &&
        path.node.object.property.name === "meta"
      ) {
        if (path.node.property.name === "env") {
          // Replace import.meta.env with process.env
          path.replaceWithSourceString('(typeof process !== "undefined" && process.env || {})')
        } else if (path.node.property.name === "url") {
          // Replace import.meta.url with a fallback
          path.replaceWithSourceString(
            '"file:///" + (typeof __filename !== "undefined" ? __filename : "unknown")',
          )
        }
      }
    },
  },
})

module.exports = function (api) {
  api.cache(true)
  return {
    presets: ["babel-preset-expo"],
    plugins: [
      importMetaPlugin,
      // Required by @xmtp/react-native-sdk — its generated bindings use
      // `export * as …` re-export syntax that older RN/Expo Babel setups
      // don't transform by default.
      "@babel/plugin-proposal-export-namespace-from",
      [
        "module:react-native-dotenv",
        {
          moduleName: "@env",
          path: ".env",
          blacklist: null,
          whitelist: null,
          safe: false,
          allowUndefined: true,
        },
      ],
      "react-native-reanimated/plugin", // Must be last in the plugins array
    ],
    env: {
      // Release bundles (Metro sets BABEL_ENV=production when dev=false): strip console calls so
      // stray logs — ours or a dependency's — never reach the globally-readable iOS system log.
      // `error` is kept for crash diagnostics; routine logging goes through the front-core logger,
      // which is silent in release anyway.
      production: {
        plugins: [["transform-remove-console", { exclude: ["error"] }]],
      },
    },
    overrides: [
      {
        // Only apply TypeScript plugin to .ts and .tsx files
        test: /\.tsx?$/,
        plugins: [
          [
            "@babel/plugin-transform-typescript",
            {
              allowDeclareFields: true, // Allow TypeScript 'declare' keyword
              onlyRemoveTypeImports: true, // Preserve value imports
            },
          ],
        ],
      },
    ],
  }
}
