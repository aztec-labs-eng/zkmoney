import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { test } from "node:test"
import config from "../app.config.ts"

const { RELEASE_SIGNING, releaseSigning, versionCode } = createRequire(import.meta.url)(
  "../plugins/androidRelease.js",
)

/** Google Play's largest versionCode. */
const PLAY_MAX = 2_100_000_000

/** The signing part of the `android/app/build.gradle` that Expo 58's template generates. */
const template = `android {
    defaultConfig {
        versionCode 1
        versionName "0.0.1"
    }
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            // see https://reactnative.dev/docs/signed-apk-android.
            signingConfig signingConfigs.debug
            minifyEnabled enableMinifyInReleaseBuilds
        }
    }
}
`

test("the versionCode is the minutes since 1970 in UTC, so a build a minute later has a higher one", () => {
  assert.equal(versionCode(new Date("2026-11-25T10:30:00Z")), 29_926_710)
  assert.equal(versionCode(new Date("2026-11-25T11:30:59.999+01:00")), 29_926_710)
  assert.equal(versionCode(new Date("2026-11-25T10:31:00Z")), 29_926_711)
  assert.ok(versionCode(new Date("2027-01-01T00:00:00Z")) > versionCode(new Date("2026-12-31T23:59:00Z")))
})

test("the versionCode stays under Google Play's cap until the year 5962", () => {
  assert.equal(versionCode(new Date("5962-10-13T07:59:00Z")), PLAY_MAX - 1)
})

test("the app's versionCode comes from the same minute as its iOS build number", () => {
  const minute = config.ios!.buildNumber!.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)$/, "$1-$2-$3T$4:$5:00Z")
  assert.equal(config.android!.versionCode, versionCode(new Date(minute)))
  assert.equal(config.version, "0.0.1")
})

test("a release build signs with the release key only once all four of its settings are set", () => {
  const signed = releaseSigning(template)
  for (const name of RELEASE_SIGNING) assert.ok(signed.includes(`"${name}"`))
  assert.match(signed, /findProperty\(it\) \?: System\.getenv\(it\)/)
  assert.match(signed, /if \(zkmReleaseMissing && zkmReleaseMissing\.size\(\) < zkmRelease\.size\(\)\) \{\n\s*throw new GradleException/)
  assert.ok(signed.indexOf("def zkmRelease") < signed.indexOf("android {"))
  assert.match(signed, /signingConfigs \{\n {8}if \(!zkmReleaseMissing\) \{\n {12}release \{\n {16}storeFile file\(zkmRelease\.ZKM_RELEASE_STORE_FILE\)/)
  assert.match(signed, /release \{\n(?:\s*\/\/.*\n)* {12}signingConfig zkmReleaseMissing \? signingConfigs\.debug : signingConfigs\.release\n/)
  assert.match(signed, /debug \{\n {12}signingConfig signingConfigs\.debug\n/)
  assert.equal(releaseSigning(signed), signed)
})

test("the prebuild stops when the template no longer signs its release build with the debug key", () => {
  const changed = template.replace(/(release \{\n(?:\s*\/\/.*\n)*\s*)signingConfig signingConfigs\.debug\n/, "$1")
  assert.throws(() => releaseSigning(changed), /no longer signs its release build with the debug key/)
})
