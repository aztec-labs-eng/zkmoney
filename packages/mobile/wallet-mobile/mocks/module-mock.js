// Minimal stub for Node's 'module' builtin
function createRequire() {
  const fn = () => {
    throw new Error("module.createRequire is not available in React Native")
  }
  fn.resolve = () => {
    throw new Error("module.createRequire.resolve is not available in React Native")
  }
  return fn
}

class Module {}
Module.createRequire = createRequire
Module.builtinModules = []

module.exports = {
  createRequire,
  builtinModules: [],
  Module,
  default: { createRequire, builtinModules: [], Module },
}
