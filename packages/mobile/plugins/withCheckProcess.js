const { withMainApplication } = require("expo/config-plugins")

/**
 * TEST ONLY (branch test/transfer-check-android). wallet-engine's TransferCheckJob runs in the
 * `:check` process. Android starts MainApplication there too, so this stops it before React Native
 * and the Expo modules start.
 */
function skipAppStartInCheckProcess(src) {
  const marker = 'Application.getProcessName().endsWith(":check")'
  if (src.includes(marker)) return src
  if (!src.includes("super.onCreate()\n")) throw new Error("MainApplication has no super.onCreate()")
  return src.replace("super.onCreate()\n", `super.onCreate()\n    if (${marker}) return\n`)
}

/** @type {import("expo/config-plugins").ConfigPlugin} */
module.exports = (config) =>
  withMainApplication(config, (config) => {
    config.modResults.contents = skipAppStartInCheckProcess(config.modResults.contents)
    return config
  })
module.exports.skipAppStartInCheckProcess = skipAppStartInCheckProcess
