const { withAppBuildGradle } = require("expo/config-plugins")
const { releaseSigning } = require("./androidRelease")

/** @type {import("expo/config-plugins").ConfigPlugin<{ uploadCertificate: string }>} */
module.exports = (config, { uploadCertificate } = {}) =>
  withAppBuildGradle(config, (config) => {
    config.modResults.contents = releaseSigning(config.modResults.contents, uploadCertificate)
    return config
  })
