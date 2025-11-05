// // Custom Babel plugin to transform import.meta
// const importMetaPlugin = () => ({
//   name: "transform-import-meta",
//   visitor: {
//     MetaProperty(path) {
//       if (path.node.meta.name === "import" && path.node.property.name === "meta") {
//         // Replace import.meta with a global object
//         path.replaceWithSourceString(
//           '(typeof globalThis !== "undefined" ? globalThis : global).__importMeta || {}',
//         )
//       }
//     },
//     MemberExpression(path) {
//       if (
//         path.node.object.type === "MetaProperty" &&
//         path.node.object.meta.name === "import" &&
//         path.node.object.property.name === "meta"
//       ) {
//         if (path.node.property.name === "env") {
//           // Replace import.meta.env with process.env
//           path.replaceWithSourceString('(typeof process !== "undefined" && process.env || {})')
//         } else if (path.node.property.name === "url") {
//           // Replace import.meta.url with a fallback
//           path.replaceWithSourceString(
//             '"file:///" + (typeof __filename !== "undefined" ? __filename : "unknown")',
//           )
//         }
//       }
//     },
//   },
// })

// module.exports = function (api) {
//   api.cache(true)
//   return {
//     // presets: ["babel-preset-expo"],
//     presets: ["babel-preset-expo"],
//     overrides: [
//       {
//         test: [
//           "./src",
//           "../foundation/src",
//           "../pxe/src",
//           "../simulator/src",
//           "../bb-prover/src",
//           "../kv-store/src",
//         ],
//         plugins: [
//           importMetaPlugin,
//           [
//             "module:react-native-dotenv",
//             { moduleName: "@env", path: ".env", allowUndefined: true },
//           ],
//         ],
//       },
//     ],
//     plugins: [
//       // importMetaPlugin,
//       [
//         "module:react-native-dotenv",
//         {
//           moduleName: "@env",
//           path: ".env",
//           blacklist: null,
//           whitelist: null,
//           safe: false,
//           allowUndefined: true,
//         },
//       ],
//       // "react-native-reanimated/plugin", // Temporarily disabled to test RN roundToNearestPixel error
//     ],
//   }
// }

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
