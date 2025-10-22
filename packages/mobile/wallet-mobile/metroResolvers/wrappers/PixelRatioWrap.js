"use strict"

// Wrapper to observe export shape while preserving original behavior
const original = require("react-native/Libraries/Utilities/PixelRatio")
const mod = original && (original.default || original)

try {
  console.log(
    "[trace:PixelRatio] type:",
    typeof mod,
    "keys:",
    mod && Object.keys(mod || {}),
    "has get:",
    !!(mod && mod.get),
    "has roundToNearestPixel:",
    !!(mod && mod.roundToNearestPixel),
  )
} catch (e) {
  console.log("[trace:PixelRatio] error inspecting:", e && e.message)
}

const proxy = new Proxy(mod || {}, {
  set(target, prop, value) {
    try {
      console.log("[trace:PixelRatio:set]", String(prop), "->", typeof value)
    } catch (_) {}
    // Perform the write
    target[prop] = value
    return true
  },
})

module.exports = original
module.exports.default = proxy
