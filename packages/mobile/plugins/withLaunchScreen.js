const { copyFileSync } = require("node:fs")
const { join } = require("node:path")
const { withDangerousMod } = require("expo/config-plugins")

/** @type {import("expo/config-plugins").ConfigPlugin} */
module.exports = (config) =>
  withDangerousMod(config, [
    "ios",
    async (config) => {
      const { projectRoot, platformProjectRoot, projectName = "" } = config.modRequest
      copyFileSync(
        join(projectRoot, "assets/LaunchScreen.storyboard"),
        join(platformProjectRoot, projectName, "SplashScreen.storyboard"),
      )
      return config
    },
  ])
