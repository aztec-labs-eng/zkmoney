"use strict"

// Wrapper to observe export shape while preserving original behavior
const original = require("react-native/Libraries/Utilities/Dimensions")
const mod = original && (original.default || original)

try {
  const win = mod && mod.get ? mod.get("window") : undefined
  console.log(
    "[trace:Dimensions] type:",
    typeof mod,
    "keys:",
    mod && Object.keys(mod || {}),
    "window:",
    win,
  )
} catch (e) {
  console.log("[trace:Dimensions] error inspecting:", e && e.message)
}

const proxy = new Proxy(mod || {}, {
  set(target, prop, value) {
    try {
      console.log("[trace:Dimensions:set]", String(prop), "->", typeof value)
    } catch (_) {}
    target[prop] = value
    return true
  },
})

module.exports = original
module.exports.default = proxy
