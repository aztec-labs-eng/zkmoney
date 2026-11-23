const { withAppBuildGradle } = require("expo/config-plugins")

// Signs release builds with the keystore that ~/.gradle/gradle.properties names in ZKM_KEYSTORE_FILE,
// ZKM_KEYSTORE_PASSWORD, ZKM_KEY_ALIAS and ZKM_KEY_PASSWORD; without them, with the debug key.
const signing = `
        release {
            if (findProperty('ZKM_KEYSTORE_FILE')) {
                storeFile file(findProperty('ZKM_KEYSTORE_FILE'))
                storePassword findProperty('ZKM_KEYSTORE_PASSWORD')
                keyAlias findProperty('ZKM_KEY_ALIAS')
                keyPassword findProperty('ZKM_KEY_PASSWORD')
            }
        }`

function replaceOnce(text, from, to) {
  if (!text.includes(from)) throw new Error(`withReleaseSigning: build.gradle has no ${JSON.stringify(from)}`)
  return text.replace(from, to)
}

module.exports = (config) =>
  withAppBuildGradle(config, (config) => {
    let gradle = config.modResults.contents
    if (gradle.includes("ZKM_KEYSTORE_FILE")) return config
    gradle = replaceOnce(gradle, "            keyPassword 'android'\n        }", `            keyPassword 'android'\n        }${signing}`)
    gradle = replaceOnce(
      gradle,
      "            // see https://reactnative.dev/docs/signed-apk-android.\n            signingConfig signingConfigs.debug",
      "            // see https://reactnative.dev/docs/signed-apk-android.\n            signingConfig findProperty('ZKM_KEYSTORE_FILE') ? signingConfigs.release : signingConfigs.debug",
    )
    config.modResults.contents = gradle
    return config
  })
