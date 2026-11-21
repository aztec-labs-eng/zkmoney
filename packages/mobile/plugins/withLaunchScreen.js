const { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs")
const { join } = require("node:path")
const {
  AndroidConfig,
  withAndroidColors,
  withAndroidColorsNight,
  withAndroidStyles,
  withDangerousMod,
} = require("expo/config-plugins")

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
 * Android: the brand tile on the page color while the app starts. From Android 12 the system draws
 * it through the splash screen attributes; before, the window background draws the same.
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
    const parent = { name: "Theme.App.SplashScreen", parent: "AppTheme" }
    for (const [name, value, targetApi] of [
      ["android:windowBackground", "@drawable/launch_screen"],
      ["android:windowSplashScreenBackground", "@color/splashscreen_background", "31"],
      ["android:windowSplashScreenAnimatedIcon", "@drawable/splashscreen_logo", "31"],
    ]) {
      config.modResults = AndroidConfig.Styles.assignStylesValue(config.modResults, {
        add: true,
        parent,
        name,
        value,
        targetApi,
      })
    }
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
      writeFileSync(
        join(res, "drawable/launch_screen.xml"),
        '<layer-list xmlns:android="http://schemas.android.com/apk/res/android">\n' +
          '  <item android:drawable="@color/splashscreen_background"/>\n' +
          '  <item>\n' +
          '    <bitmap android:gravity="center" android:src="@drawable/splashscreen_logo"/>\n' +
          "  </item>\n" +
          "</layer-list>\n",
      )
      return config
    },
  ])
}

/** @type {import("expo/config-plugins").ConfigPlugin} */
module.exports = (config) => withAndroidLaunchScreen(withIosLaunchScreen(config))
