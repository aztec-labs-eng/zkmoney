/**
 * The large-screen edit to the Android manifest that needs no Expo: `withAndroidLargeScreens.js`
 * applies it, and `test/androidLargeScreens.test.ts` runs it on the generated manifest.
 */

/**
 * Android 16's opt-out from its large-screen rules. An app that targets API 36 fills any display
 * whose shorter side is at least 600 dp, whatever orientation, aspect ratio and resizing it asks for.
 * With this property in `<application>`, Android keeps the app's portrait lock there and letterboxes
 * the app, as it did before Android 16. It does nothing once the app targets API 37.
 */
const ALLOW_RESTRICTED_RESIZABILITY = "android.window.PROPERTY_COMPAT_ALLOW_RESTRICTED_RESIZABILITY"

/**
 * Sets the opt-out to true in the manifest's `<application>`, which `withAndroidManifest` hands over
 * as xml2js parsed it. Throws when the manifest has no `<application>`, rather than build an app that
 * fills large screens.
 */
function letterboxLargeScreens(androidManifest) {
  const [application] = androidManifest.manifest.application ?? []
  if (!application) {
    throw new Error(
      "AndroidManifest.xml has no <application> to keep the portrait lock on large screens in",
    )
  }
  application.property = [
    ...(application.property ?? []).filter(
      ({ $ }) => $["android:name"] !== ALLOW_RESTRICTED_RESIZABILITY,
    ),
    { $: { "android:name": ALLOW_RESTRICTED_RESIZABILITY, "android:value": "true" } },
  ]
  return androidManifest
}

module.exports = { ALLOW_RESTRICTED_RESIZABILITY, letterboxLargeScreens }
