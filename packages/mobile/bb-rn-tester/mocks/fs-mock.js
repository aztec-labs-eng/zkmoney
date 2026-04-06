const createError = (method, path) => {
  return new Error(
    `fs.${method}() is not supported in React Native. Attempted to access: ${path || "unknown path"}.`
  )
}

const fs = {
  readFileSync: (path) => { throw createError("readFileSync", path) },
  readFile: (path, options, callback) => {
    const cb = typeof options === "function" ? options : callback
    if (cb) setTimeout(() => cb(createError("readFile", path)), 0)
  },
  writeFileSync: (path) => { throw createError("writeFileSync", path) },
  writeFile: (path, data, options, callback) => {
    const cb = typeof options === "function" ? options : callback
    if (cb) setTimeout(() => cb(createError("writeFile", path)), 0)
  },
  existsSync: () => false,
  exists: (path, callback) => { if (callback) setTimeout(() => callback(false), 0) },
  statSync: (path) => { throw createError("statSync", path) },
  stat: (path, callback) => { if (callback) setTimeout(() => callback(createError("stat", path)), 0) },
  readdirSync: (path) => { throw createError("readdirSync", path) },
  readdir: (path, callback) => { if (callback) setTimeout(() => callback(createError("readdir", path)), 0) },
  mkdirSync: (path) => { throw createError("mkdirSync", path) },
  mkdir: (path, options, callback) => {
    const cb = typeof options === "function" ? options : callback
    if (cb) setTimeout(() => cb(createError("mkdir", path)), 0)
  },
  unlinkSync: (path) => { throw createError("unlinkSync", path) },
  unlink: (path, callback) => { if (callback) setTimeout(() => callback(createError("unlink", path)), 0) },
}

const promises = {
  readFile: async (path) => { throw createError("readFile", path) },
  writeFile: async (path) => { throw createError("writeFile", path) },
  stat: async (path) => { throw createError("stat", path) },
  readdir: async (path) => { throw createError("readdir", path) },
  mkdir: async (path) => { throw createError("mkdir", path) },
  unlink: async (path) => { throw createError("unlink", path) },
  access: async (path) => { throw createError("access", path) },
}

fs.promises = promises
module.exports = fs
module.exports.default = fs
module.exports.promises = promises
