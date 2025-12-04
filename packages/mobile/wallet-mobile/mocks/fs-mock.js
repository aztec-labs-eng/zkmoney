// Mock fs module for React Native
// This prevents build errors when Node.js fs module is imported
// but provides helpful error messages at runtime

const createError = (method, path) => {
  return new Error(
    `fs.${method}() is not supported in React Native. ` +
      `Attempted to access: ${path || "unknown path"}. ` +
      `Consider using React Native's file system APIs or AsyncStorage instead.`,
  )
}

const fs = {
  readFileSync: (path, options) => {
    // Special case for WASM files - these need to be handled differently in RN
    if (typeof path === "string" && path.endsWith(".wasm")) {
      throw new Error(
        `WASM files cannot be loaded using fs.readFileSync in React Native. ` +
          `Path: ${path}. Consider using a mock implementation or ` +
          `pre-bundling the WASM as a JavaScript module.`,
      )
    }
    throw createError("readFileSync", path)
  },

  readFile: (path, options, callback) => {
    const cb = typeof options === "function" ? options : callback
    if (cb) {
      setTimeout(() => cb(createError("readFile", path)), 0)
    }
  },

  writeFileSync: (path, data, options) => {
    throw createError("writeFileSync", path)
  },

  writeFile: (path, data, options, callback) => {
    const cb = typeof options === "function" ? options : callback
    if (cb) {
      setTimeout(() => cb(createError("writeFile", path)), 0)
    }
  },

  existsSync: (path) => {
    console.warn(`fs.existsSync() called with path: ${path} - returning false (React Native)`)
    return false
  },

  exists: (path, callback) => {
    console.warn(`fs.exists() called with path: ${path} - returning false (React Native)`)
    if (callback) {
      setTimeout(() => callback(false), 0)
    }
  },

  statSync: (path) => {
    throw createError("statSync", path)
  },

  stat: (path, callback) => {
    if (callback) {
      setTimeout(() => callback(createError("stat", path)), 0)
    }
  },

  readdirSync: (path) => {
    throw createError("readdirSync", path)
  },

  readdir: (path, callback) => {
    if (callback) {
      setTimeout(() => callback(createError("readdir", path)), 0)
    }
  },

  mkdirSync: (path) => {
    throw createError("mkdirSync", path)
  },

  mkdir: (path, options, callback) => {
    const cb = typeof options === "function" ? options : callback
    if (cb) {
      setTimeout(() => cb(createError("mkdir", path)), 0)
    }
  },

  unlinkSync: (path) => {
    throw createError("unlinkSync", path)
  },

  unlink: (path, callback) => {
    if (callback) {
      setTimeout(() => callback(createError("unlink", path)), 0)
    }
  },
}

// Promises API (for fs/promises imports)
const promises = {
  readFile: async (path, options) => {
    throw createError("readFile", path)
  },
  writeFile: async (path, data, options) => {
    throw createError("writeFile", path)
  },
  stat: async (path) => {
    throw createError("stat", path)
  },
  readdir: async (path) => {
    throw createError("readdir", path)
  },
  mkdir: async (path, options) => {
    throw createError("mkdir", path)
  },
  unlink: async (path) => {
    throw createError("unlink", path)
  },
  access: async (path) => {
    throw createError("access", path)
  },
}

fs.promises = promises

// Support both CommonJS and ES modules
module.exports = fs
module.exports.default = fs
module.exports.promises = promises

// Also support named exports
Object.keys(fs).forEach((key) => {
  module.exports[key] = fs[key]
})
