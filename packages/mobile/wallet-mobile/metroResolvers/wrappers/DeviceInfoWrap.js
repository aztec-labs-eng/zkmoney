"use strict"

// Wrapper to observe export shape while preserving original behavior
const original = require("react-native/Libraries/Utilities/DeviceInfo")
const mod = original && (original.default || original)

try {
  console.log("[trace:DeviceInfo] type:", typeof mod, "keys:", mod && Object.keys(mod || {}))
} catch (e) {
  console.log("[trace:DeviceInfo] error inspecting:", e && e.message)
}

const proxy = new Proxy(mod || {}, {
  set(target, prop, value) {
    try {
      console.log("[trace:DeviceInfo:set]", String(prop), "->", typeof value)
    } catch (_) {}
    target[prop] = value
    return true
  },
})

module.exports = original
module.exports.default = proxy
