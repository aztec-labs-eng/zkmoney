const { withAndroidManifest } = require("expo/config-plugins")
const { letterboxLargeScreens } = require("./androidLargeScreens")

/** @type {import("expo/config-plugins").ConfigPlugin} */
module.exports = (config) =>
  withAndroidManifest(config, (config) => {
    config.modResults = letterboxLargeScreens(config.modResults)
    return config
  })
