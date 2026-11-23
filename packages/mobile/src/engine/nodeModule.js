// node:module for Node-only code that calls createRequire at load but never runs, such as labs' L1
// deploy scripts.
exports.createRequire = () => {
  const require = () => {
    throw new Error("require is unavailable in Hermes")
  }
  require.resolve = require
  return require
}
