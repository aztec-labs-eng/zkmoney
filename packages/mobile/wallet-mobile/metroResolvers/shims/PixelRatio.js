"use strict"

// Standalone PixelRatio implementation using Dimensions (avoids RN index cycles)
const DimensionsMod = require("react-native/Libraries/Utilities/Dimensions")
const Dimensions = DimensionsMod && (DimensionsMod.default || DimensionsMod)

function get() {
  try {
    const w = Dimensions && Dimensions.get ? Dimensions.get("window") : null
    return (w && (w.scale || 1)) || 1
  } catch (_) {
    return 1
  }
}

function getFontScale() {
  try {
    const w = Dimensions && Dimensions.get ? Dimensions.get("window") : null
    return (w && (w.fontScale || get())) || get()
  } catch (_) {
    return get()
  }
}

function getPixelSizeForLayoutSize(layoutSize) {
  return Math.round(layoutSize * get())
}

function roundToNearestPixel(layoutSize) {
  const ratio = get()
  return Math.round(layoutSize * ratio) / ratio
}

const PixelRatio = {
  get,
  getFontScale,
  getPixelSizeForLayoutSize,
  roundToNearestPixel,
  startDetecting() {},
}

module.exports = PixelRatio
module.exports.default = PixelRatio
