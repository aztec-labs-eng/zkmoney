/**
 * The Android release build's edits that need no Expo: `withAndroidRelease.js` applies them, and
 * `src/androidRelease.test.ts` runs them on the generated file's text.
 */

/** The Gradle properties, or else environment variables, that name the key a release build signs with. */
const RELEASE_SIGNING = [
  "ZKM_RELEASE_STORE_FILE",
  "ZKM_RELEASE_STORE_PASSWORD",
  "ZKM_RELEASE_KEY_ALIAS",
  "ZKM_RELEASE_KEY_PASSWORD",
]

/**
 * The `versionCode` of a build generated at `date`: the whole minutes since 1970 in UTC. Google Play
 * refuses a versionCode it already has, and Android updates an app only to a higher one, so each build
 * must rise. A count of minutes does, and stays under Play's cap of 2,100,000,000 until the year 5962.
 * iOS's build number, the same minute written as `YYYYMMDDHHmm`, is already over that cap.
 */
function versionCode(date) {
  return Math.floor(date.getTime() / 60_000)
}

/**
 * Signs the release build with the key that `RELEASE_SIGNING` names, read when Gradle runs, so no
 * password is written into `android/`. With none of them set, the release build keeps the debug key.
 * With only some, Gradle stops and names the missing ones. Throws when Expo's template no longer signs
 * its release build with the debug key, rather than leave the release build's key to the template.
 */
function releaseSigning(buildGradle) {
  if (buildGradle.includes(RELEASE_SIGNING[0])) return buildGradle
  const android = /^android \{$/m
  const signingConfigs = /^(\s*)signingConfigs \{\n/m
  const releaseKey = /^(\s*release \{\n(?:\s*\/\/.*\n)*\s*)signingConfig signingConfigs\.debug$/m
  if (![android, signingConfigs, releaseKey].every((pattern) => pattern.test(buildGradle))) {
    throw new Error(
      "android/app/build.gradle no longer signs its release build with the debug key: sign it with the release key there instead",
    )
  }
  const names = RELEASE_SIGNING.map((name) => `"${name}"`).join(", ")
  const read = `def zkmRelease = [${names}].collectEntries { [(it): findProperty(it) ?: System.getenv(it)] }
def zkmReleaseMissing = zkmRelease.findAll { !it.value }.keySet()
if (zkmReleaseMissing && zkmReleaseMissing.size() < zkmRelease.size()) {
    throw new GradleException("A release build signs with its own key only when all of \${zkmRelease.keySet().join(', ')} are set. Missing: \${zkmReleaseMissing.join(', ')}")
}

`
  return buildGradle
    .replace(android, (line) => read + line)
    .replace(
      signingConfigs,
      (line, indent) => `${line}${indent}    if (!zkmReleaseMissing) {
${indent}        release {
${indent}            storeFile file(zkmRelease.ZKM_RELEASE_STORE_FILE)
${indent}            storePassword zkmRelease.ZKM_RELEASE_STORE_PASSWORD
${indent}            keyAlias zkmRelease.ZKM_RELEASE_KEY_ALIAS
${indent}            keyPassword zkmRelease.ZKM_RELEASE_KEY_PASSWORD
${indent}        }
${indent}    }
`,
    )
    .replace(releaseKey, "$1signingConfig zkmReleaseMissing ? signingConfigs.debug : signingConfigs.release")
}

module.exports = { RELEASE_SIGNING, releaseSigning, versionCode }
