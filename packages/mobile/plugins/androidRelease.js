/**
 * The Android release build's edits that need no Expo: `withAndroidRelease.js` applies them, and
 * `test/androidRelease.test.ts` runs them on the generated file's text.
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

/** A certificate's SHA-256 as keytool prints it: 32 bytes in upper-case hex, joined by colons. */
const SHA256_FINGERPRINT = /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/

/** The lines around the settings and the key check that `releaseSigning` writes, so a later prebuild finds and replaces them. */
const BEGIN = "// @generated begin zkm-release-signing (plugins/withAndroidRelease.js)"
const END = "// @generated end zkm-release-signing"

/**
 * Signs the release build with the key that `RELEASE_SIGNING` names, read when Gradle runs, so no
 * password is written into `android/`. With none of them set, the release build keeps the debug key.
 * With only some, Gradle stops and names the missing ones. With all of them, Gradle stops unless the
 * key's certificate has the SHA-256 `uploadCertificate`, the variant's upload key, so settings meant
 * for one variant, such as a computer's `~/.gradle/gradle.properties`, never sign another. A prebuild
 * with `--no-clean` replaces the check an earlier one wrote, so `android/` generated for one variant
 * never keeps its upload certificate for another. Throws on a signing block without both markers, as an
 * older prebuild wrote it, since it can't tell whether that block checks the key. Throws when Expo's
 * template no longer signs its release build with the debug key, rather than leave the release build's
 * key to the template.
 */
function releaseSigning(buildGradle, uploadCertificate) {
  if (!SHA256_FINGERPRINT.test(uploadCertificate ?? "")) {
    throw new Error(
      `The upload certificate must be a SHA-256 fingerprint as keytool prints it, not "${uploadCertificate}"`,
    )
  }
  const names = RELEASE_SIGNING.map((name) => `"${name}"`).join(", ")
  const read = `${BEGIN}
def zkmRelease = [${names}].collectEntries { [(it): findProperty(it) ?: System.getenv(it)] }
def zkmReleaseMissing = zkmRelease.findAll { !it.value }.keySet()
if (zkmReleaseMissing && zkmReleaseMissing.size() < zkmRelease.size()) {
    throw new GradleException("A release build signs with its own key only when all of \${zkmRelease.keySet().join(', ')} are set. Missing: \${zkmReleaseMissing.join(', ')}")
}
if (!zkmReleaseMissing) {
    def zkmKeys = java.security.KeyStore.getInstance(java.security.KeyStore.getDefaultType())
    file(zkmRelease.ZKM_RELEASE_STORE_FILE).withInputStream { zkmKeys.load(it, zkmRelease.ZKM_RELEASE_STORE_PASSWORD.toCharArray()) }
    def zkmCertificate = zkmKeys.getCertificate(zkmRelease.ZKM_RELEASE_KEY_ALIAS)
    def zkmSha256 = zkmCertificate ? java.security.MessageDigest.getInstance("SHA-256").digest(zkmCertificate.encoded).collect { String.format("%02X", it & 0xff) }.join(":") : "missing"
    if (zkmSha256 != "${uploadCertificate}") {
        throw new GradleException("This build signs only with the upload key whose SHA-256 is ${uploadCertificate}. The certificate of ZKM_RELEASE_KEY_ALIAS in ZKM_RELEASE_STORE_FILE is \${zkmSha256}.")
    }
}
${END}`
  const begin = buildGradle.indexOf(BEGIN)
  const end = buildGradle.indexOf(END, begin)
  if (begin !== -1 && end !== -1) {
    return buildGradle.slice(0, begin) + read + buildGradle.slice(end + END.length)
  }
  if (buildGradle.includes(RELEASE_SIGNING[0])) {
    throw new Error(
      "android/app/build.gradle has a release signing block without both of its markers, as an older prebuild wrote it, so it may not check the key: run the same prebuild again with --clean",
    )
  }
  const android = /^android \{$/m
  const signingConfigs = /^(\s*)signingConfigs \{\n/m
  const releaseKey = /^(\s*release \{\n(?:\s*\/\/.*\n)*\s*)signingConfig signingConfigs\.debug$/m
  if (![android, signingConfigs, releaseKey].every((pattern) => pattern.test(buildGradle))) {
    throw new Error(
      "android/app/build.gradle no longer signs its release build with the debug key: sign it with the release key there instead",
    )
  }
  return buildGradle
    .replace(android, (line) => `${read}\n\n${line}`)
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
