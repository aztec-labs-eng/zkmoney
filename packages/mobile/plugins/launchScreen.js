/**
 * The launch screen's Android edits that need no Expo: `withLaunchScreen.js` applies them, and
 * `test/launchScreen.test.ts` runs them on the generated files' text.
 */

/**
 * The launch theme, on AndroidX's `Theme.SplashScreen`: Android 12's splash screen, which AndroidX
 * also draws before Android 12, with the page color and the brand tile. It hands over to `AppTheme`.
 */
function launchTheme(styles) {
  const name = "Theme.App.SplashScreen"
  const item = [
    ["windowSplashScreenBackground", "@color/splashscreen_background"],
    ["windowSplashScreenAnimatedIcon", "@drawable/splashscreen_logo"],
    ["postSplashScreenTheme", "@style/AppTheme"],
  ].map(([key, value]) => ({ $: { name: key }, _: value }))
  styles.resources.style = [
    ...(styles.resources.style ?? []).filter(({ $ }) => $.name !== name),
    { $: { name, parent: "Theme.SplashScreen" }, item },
  ]
  return styles
}

/**
 * The activity holds the launch screen until the app's first frame (`LaunchScreen.kt`), in place of
 * Expo's template setting `AppTheme` before `super.onCreate`. Throws when the template no longer
 * does, rather than build an app whose launch screen goes before its first frame.
 */
function holdLaunchScreen(mainActivity) {
  if (mainActivity.includes("LaunchScreen.hold(this)")) return mainActivity
  const setTheme = /^(\s*)setTheme\(R\.style\.AppTheme\);?[ \t]*$/m
  if (!setTheme.test(mainActivity)) {
    throw new Error("MainActivity.kt no longer sets AppTheme before super.onCreate: hold the launch screen there instead")
  }
  return mainActivity
    .replace(setTheme, "$1LaunchScreen.hold(this)")
    .replace(/^package .*$/m, "$&\n\nimport money.zk.walletengine.LaunchScreen")
}

module.exports = { holdLaunchScreen, launchTheme }
