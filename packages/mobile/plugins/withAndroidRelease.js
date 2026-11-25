const { withAppBuildGradle } = require("expo/config-plugins")
const { releaseSigning } = require("./androidRelease")

/** @type {import("expo/config-plugins").ConfigPlugin} */
module.exports = (config) =>
  withAppBuildGradle(config, (config) => {
    config.modResults.contents = releaseSigning(config.modResults.contents)
    return config
  })
