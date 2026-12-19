const { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync } = require("node:fs")
const { join } = require("node:path")
const {
  AndroidConfig,
  withAndroidColors,
  withAndroidColorsNight,
  withAndroidStyles,
  withDangerousMod,
  withMainActivity,
} = require("expo/config-plugins")
const { holdLaunchScreen, launchTheme } = require("./launchScreen")

/** The launch screen's page color in one appearance, from iOS's LaunchBackground.colorset. */
function background(projectRoot, dark) {
  const { colors } = JSON.parse(readFileSync(join(projectRoot, "assets/LaunchBackground.colorset/Contents.json"), "utf8"))
  const { red, green, blue } = colors.find((entry) => !!entry.appearances === dark).color.components
  return "#" + [red, green, blue].map((channel) => channel.slice(2)).join("")
}

/** iOS: the launch storyboard, its page color and the brand tile it centers. */
const withIosLaunchScreen = (config) =>
  withDangerousMod(config, [
    "ios",
    async (config) => {
      const { projectRoot, platformProjectRoot, projectName = "" } = config.modRequest
      const app = join(platformProjectRoot, projectName)
      copyFileSync(join(projectRoot, "assets/LaunchScreen.storyboard"), join(app, "SplashScreen.storyboard"))
      for (const asset of ["LaunchBackground.colorset", "LaunchMark.imageset"]) {
        cpSync(join(projectRoot, "assets", asset), join(app, "Images.xcassets", asset), { recursive: true })
      }
      return config
    },
  ])

/**
 * Android: the brand tile on the page color while the app starts, through Android 12's splash screen,
 * which AndroidX draws the same before Android 12. The activity keeps it until the app's first frame.
 */
const withAndroidLaunchScreen = (config) => {
  config = withAndroidColors(config, (config) => {
    config.modResults = AndroidConfig.Colors.assignColorValue(config.modResults, {
      name: "splashscreen_background",
      value: background(config.modRequest.projectRoot, false),
    })
    return config
  })
  config = withAndroidColorsNight(config, (config) => {
    config.modResults = AndroidConfig.Colors.assignColorValue(config.modResults, {
      name: "splashscreen_background",
      value: background(config.modRequest.projectRoot, true),
    })
    return config
  })
  config = withAndroidStyles(config, (config) => {
    config.modResults = launchTheme(config.modResults)
    return config
  })
  config = withMainActivity(config, (config) => {
    config.modResults.contents = holdLaunchScreen(config.modResults.contents)
    return config
  })
  return withDangerousMod(config, [
    "android",
    async (config) => {
      const res = join(config.modRequest.platformProjectRoot, "app/src/main/res")
      for (const density of ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"]) {
        rmSync(join(res, "drawable-" + density, "splashscreen_logo.png"), { force: true })
      }
      mkdirSync(join(res, "drawable-xxxhdpi"), { recursive: true })
      copyFileSync(
        join(config.modRequest.projectRoot, "assets/splash-icon.png"),
        join(res, "drawable-xxxhdpi/splashscreen_logo.png"),
      )
      return config
    },
  ])
}

/** @type {import("expo/config-plugins").ConfigPlugin} */
module.exports = (config) => withAndroidLaunchScreen(withIosLaunchScreen(config))
