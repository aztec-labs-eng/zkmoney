// Mock for Node.js "url" module
// Required by @aztec/bb.js worker factory (never used on mobile)

module.exports = {
  URL: globalThis.URL,
  URLSearchParams: globalThis.URLSearchParams,
  fileURLToPath: function (url) { return url },
  pathToFileURL: function (path) { return new URL("file://" + path) },
  parse: function () { return {} },
  resolve: function () { return "" },
  format: function () { return "" },
}
