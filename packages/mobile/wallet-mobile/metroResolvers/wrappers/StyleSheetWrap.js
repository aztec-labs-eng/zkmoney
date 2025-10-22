"use strict"

// Wrapper to observe export shape while preserving original behavior
const original = require("react-native/Libraries/StyleSheet/StyleSheet")
const mod = original && (original.default || original)

try {
  console.log("[trace:StyleSheet] type:", typeof mod, "keys:", mod && Object.keys(mod || {}))
} catch (e) {
  console.log("[trace:StyleSheet] error inspecting:", e && e.message)
}

const proxy = new Proxy(mod || {}, {
  set(target, prop, value) {
    try {
      console.log("[trace:StyleSheet:set]", String(prop), "->", typeof value)
    } catch (_) {}
    target[prop] = value
    return true
  },
})

module.exports = original
module.exports.default = proxy
