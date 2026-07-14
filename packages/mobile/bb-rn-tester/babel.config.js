const importMetaPlugin = () => ({
  name: "transform-import-meta",
  visitor: {
    MetaProperty(path) {
      if (path.node.meta.name === "import" && path.node.property.name === "meta") {
        path.replaceWithSourceString(
          '(typeof globalThis !== "undefined" ? globalThis : global).__importMeta || {}'
        )
      }
    },
  },
})

module.exports = function (api) {
  api.cache(true)
  return {
    presets: ["babel-preset-expo"],
    plugins: [importMetaPlugin],
  }
}
