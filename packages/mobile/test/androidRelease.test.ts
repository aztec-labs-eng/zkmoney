import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { test } from "node:test"
import config, { VARIANTS } from "../app.config.ts"

const { RELEASE_SIGNING, releaseSigning, versionCode } = createRequire(import.meta.url)(
  "../plugins/androidRelease.js",
)

/** An upload certificate's SHA-256, as keytool prints it. */
const CERTIFICATE =
  "FA:AA:FD:87:90:EF:7C:B4:E5:9A:15:6C:41:DD:78:EE:54:6A:F2:7A:0E:28:E6:10:17:AE:F0:F2:B2:92:CA:D6"

/** Another variant's upload certificate's SHA-256. */
const OTHER_CERTIFICATE =
  "85:22:D2:81:4E:89:E2:DD:02:35:11:58:F0:66:8D:A6:9C:B4:76:32:2F:DC:41:E6:AF:84:D7:E0:26:23:ED:43"

/** The lines `releaseSigning` writes around its settings and key check. */
const MARKERS = /^\/\/ @generated (?:begin|end) zkm-release-signing.*\n/gm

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
  assert.ok(
    versionCode(new Date("2027-01-01T00:00:00Z")) > versionCode(new Date("2026-12-31T23:59:00Z")),
  )
})

test("the versionCode stays under Google Play's cap until the year 5962", () => {
  assert.equal(versionCode(new Date("5962-10-13T07:59:00Z")), PLAY_MAX - 1)
})

test("the app's versionCode comes from the same minute as its iOS build number", () => {
  const minute = config.ios!.buildNumber!.replace(
    /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)$/,
    "$1-$2-$3T$4:$5:00Z",
  )
  assert.equal(config.android!.versionCode, versionCode(new Date(minute)))
})

test("a release build signs with the release key only once all four of its settings are set", () => {
  const signed = releaseSigning(template, CERTIFICATE)
  for (const name of RELEASE_SIGNING) assert.ok(signed.includes(`"${name}"`))
  assert.match(signed, /findProperty\(it\) \?: System\.getenv\(it\)/)
  assert.match(
    signed,
    /if \(zkmReleaseMissing && zkmReleaseMissing\.size\(\) < zkmRelease\.size\(\)\) \{\n\s*throw new GradleException/,
  )
  assert.ok(signed.indexOf("def zkmRelease") < signed.indexOf("android {"))
  assert.match(
    signed,
    /signingConfigs \{\n {8}if \(!zkmReleaseMissing\) \{\n {12}release \{\n {16}storeFile file\(zkmRelease\.ZKM_RELEASE_STORE_FILE\)/,
  )
  assert.match(
    signed,
    /release \{\n(?:\s*\/\/.*\n)* {12}signingConfig zkmReleaseMissing \? signingConfigs\.debug : signingConfigs\.release\n/,
  )
  assert.match(signed, /debug \{\n {12}signingConfig signingConfigs\.debug\n/)
  assert.equal(releaseSigning(signed, CERTIFICATE), signed)
})

test("a release build signs only with the key whose certificate is its upload certificate", () => {
  const signed = releaseSigning(template, CERTIFICATE)
  const check = signed.slice(
    signed.indexOf("if (!zkmReleaseMissing) {"),
    signed.indexOf("android {"),
  )
  assert.match(check, /zkmKeys\.getCertificate\(zkmRelease\.ZKM_RELEASE_KEY_ALIAS\)/)
  assert.match(check, /MessageDigest\.getInstance\("SHA-256"\)/)
  assert.ok(
    check.includes(`if (zkmSha256 != "${CERTIFICATE}") {\n        throw new GradleException(`),
  )
})

test("a prebuild with --no-clean replaces the key check that a prebuild for another variant wrote", () => {
  const signed = releaseSigning(template, CERTIFICATE)
  const resigned = releaseSigning(signed, OTHER_CERTIFICATE)
  assert.equal(resigned, releaseSigning(template, OTHER_CERTIFICATE))
  assert.ok(!resigned.includes(CERTIFICATE))
  assert.equal(releaseSigning(resigned, CERTIFICATE), signed)
})

test("the prebuild stops on a signing block without both markers, which it can't tell checks the key", () => {
  const signed = releaseSigning(template, CERTIFICATE)
  const unmarked = signed.replace(MARKERS, "")
  const unchecked = unmarked.replace(/^if \(!zkmReleaseMissing\) \{\n[\s\S]*?^\}\n/m, "")
  const unended = signed.replace(/^\/\/ @generated end zkm-release-signing.*\n/m, "")
  assert.ok(unmarked.includes("MessageDigest"))
  assert.ok(!unchecked.includes("MessageDigest") && unchecked.includes("signingConfigs.release"))
  assert.ok(unended.includes("@generated begin zkm-release-signing"))
  for (const older of [unmarked, unchecked, unended]) {
    assert.throws(() => releaseSigning(older, CERTIFICATE), /older prebuild.*--clean/)
  }
})

test("the prebuild stops when the upload certificate isn't a SHA-256 fingerprint as keytool prints it", () => {
  for (const certificate of [
    undefined,
    "",
    CERTIFICATE.toLowerCase(),
    CERTIFICATE.slice(3),
    CERTIFICATE.replaceAll(":", ""),
  ]) {
    assert.throws(() => releaseSigning(template, certificate), /must be a SHA-256 fingerprint/)
  }
})

test("each variant has its own upload key, and the app's release build signs with its variant's", () => {
  const certificates = Object.values(VARIANTS).map((variant) => variant.uploadCertificate)
  assert.equal(new Set(certificates).size, certificates.length)
  const release = config.plugins!.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === "./plugins/withAndroidRelease",
  )
  assert.deepEqual(release, [
    "./plugins/withAndroidRelease",
    { uploadCertificate: VARIANTS.staging.uploadCertificate },
  ])
})

test("the app asks for neither drawing over other apps nor shared storage, which Expo's template adds", () => {
  assert.deepEqual(config.android!.blockedPermissions, [
    "android.permission.SYSTEM_ALERT_WINDOW",
    "android.permission.READ_EXTERNAL_STORAGE",
    "android.permission.WRITE_EXTERNAL_STORAGE",
  ])
})

test("the prebuild stops when the template no longer signs its release build with the debug key", () => {
  const changed = template.replace(
    /(release \{\n(?:\s*\/\/.*\n)*\s*)signingConfig signingConfigs\.debug\n/,
    "$1",
  )
  assert.throws(
    () => releaseSigning(changed, CERTIFICATE),
    /no longer signs its release build with the debug key/,
  )
})

test("each link host has its own verified filter, for the pages its Digital Asset Links name", () => {
  const { apex, wallet } = VARIANTS.staging.linkHosts
  const pages = (host: string, paths: string[]) => ({
    action: "VIEW",
    autoVerify: true,
    category: ["BROWSABLE", "DEFAULT"],
    data: [
      ...paths.map((path) => ({ scheme: "https", host, path })),
      { scheme: "https", host, pathPattern: "/pay/..*" },
    ],
  })
  assert.deepEqual(config.android!.intentFilters, [
    pages(apex, ["/p", "/r", "/s", "/connect"]),
    pages(wallet, ["/link", "/p", "/request", "/r", "/split", "/s", "/connect"]),
  ])
  // A claim page stays in the browser.
  assert.ok(!JSON.stringify(config.android!.intentFilters).includes("/claim"))
})
