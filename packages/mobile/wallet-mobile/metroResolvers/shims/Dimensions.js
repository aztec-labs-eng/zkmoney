"use strict"

// Ensure consumers using `.default` get a proper object
// Prefer RN's own Dimensions; otherwise, provide a safe fallback
const RN = require("react-native")
let Dimensions = RN && RN.Dimensions ? RN.Dimensions : null

if (!Dimensions) {
  // Minimal fallback to avoid crashes; values will be updated by RN later
  const listeners = new Set()
  const state = {
    window: { scale: 2, fontScale: 2, width: 390, height: 844 },
    screen: { scale: 2, fontScale: 2, width: 390, height: 844 },
  }
  Dimensions = {
    get(key) {
      return state[key] || state.window
    },
    addEventListener(_event, cb) {
      listeners.add(cb)
      return {
        remove() {
          listeners.delete(cb)
        },
      }
    },
    removeEventListener(_event, cb) {
      listeners.delete(cb)
    },
    // Non-standard; no-op placeholder
    set(_next) {},
  }
}

module.exports = Dimensions
module.exports.default = Dimensions
