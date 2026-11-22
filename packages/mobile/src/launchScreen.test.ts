import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { test } from "node:test"

const { holdLaunchScreen, launchTheme } = createRequire(import.meta.url)("../plugins/launchScreen.js")

/** The start of the `MainActivity.kt` that Expo 58's template generates. */
const template = `package money.zk.mobile.staging

import android.os.Bundle

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // This is required for expo-splash-screen.
    setTheme(R.style.AppTheme);
    super.onCreate(null)
  }
}
`

test("the activity holds the launch screen before onCreate, in place of setting its theme", () => {
  const held = holdLaunchScreen(template)
  assert.match(held, /^import money\.zk\.walletengine\.LaunchScreen$/m)
  assert.doesNotMatch(held, /setTheme/)
  assert.ok(held.indexOf("    LaunchScreen.hold(this)\n") < held.indexOf("super.onCreate(null)"))
  assert.equal(holdLaunchScreen(held), held)
})

test("a template that no longer sets AppTheme fails the prebuild", () => {
  assert.throws(() => holdLaunchScreen(template.replace("setTheme(R.style.AppTheme);", "")), /MainActivity\.kt/)
})

test("the launch theme draws Android 12's splash screen and hands over to AppTheme", () => {
  const styles = {
    resources: {
      style: [
        { $: { name: "AppTheme", parent: "Theme.AppCompat.DayNight.NoActionBar" }, item: [] },
        { $: { name: "Theme.App.SplashScreen", parent: "AppTheme" }, item: [{ $: { name: "android:windowBackground" }, _: "@drawable/launch_screen" }] },
      ],
    },
  }
  const [app, launch] = launchTheme(styles).resources.style
  assert.equal(app.$.name, "AppTheme")
  assert.deepEqual(launch, {
    $: { name: "Theme.App.SplashScreen", parent: "Theme.SplashScreen" },
    item: [
      { $: { name: "windowSplashScreenBackground" }, _: "@color/splashscreen_background" },
      { $: { name: "windowSplashScreenAnimatedIcon" }, _: "@drawable/splashscreen_logo" },
      { $: { name: "postSplashScreenTheme" }, _: "@style/AppTheme" },
    ],
  })
})
