const { execFileSync } = require("node:child_process")
const { mkdirSync, writeFileSync } = require("node:fs")
const { join } = require("node:path")
const { withXcodeProject } = require("expo/config-plugins")

const NAME = "TransferCheckService"
/** The extension's sources, relative to ios/. They live outside it, which prebuild recreates. */
const SOURCES = [
  "../modules/wallet-engine/ios/TransferCheckService/NotificationService.swift",
  "../modules/wallet-engine/ios/TransferCheckRun.swift",
  "../modules/wallet-engine/ios/transfer-check/transfer_check.swift",
]
const LIBRARY = "../modules/wallet-engine/ios/transfer-check/transfer_checkFFI.xcframework"

/**
 * TEST ONLY (branch test/transfer-check-ios-nse). iOS: the notification service extension that
 * runs transfer-check for the push server's alert pushes (TransferCheckService/NotificationService.swift).
 * It reads the check bundle from the App Group that expo-widgets gives the app.
 */
module.exports = (config) =>
  withXcodeProject(config, (config) => {
    const project = config.modResults
    const { bundleIdentifier, appleTeamId, buildNumber } = config.ios
    // expo-widgets' App Group, which it names the same way when app.config.ts names none.
    const group = `group.${bundleIdentifier}`

    const dir = join(config.modRequest.platformProjectRoot, NAME)
    mkdirSync(dir, { recursive: true })
    writePlist(join(dir, "Info.plist"), {
      CFBundleDevelopmentRegion: "$(DEVELOPMENT_LANGUAGE)",
      CFBundleDisplayName: NAME,
      CFBundleExecutable: "$(EXECUTABLE_NAME)",
      CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
      CFBundleInfoDictionaryVersion: "6.0",
      CFBundleName: "$(PRODUCT_NAME)",
      CFBundlePackageType: "$(PRODUCT_BUNDLE_PACKAGE_TYPE)",
      // iOS refuses an extension whose version differs from its app's.
      CFBundleShortVersionString: config.version,
      CFBundleVersion: buildNumber ?? "1",
      ExpoWidgetsAppGroupIdentifier: group,
      NSExtension: {
        NSExtensionPointIdentifier: "com.apple.usernotifications.service",
        NSExtensionPrincipalClass: "$(PRODUCT_MODULE_NAME).NotificationService",
      },
    })
    writePlist(join(dir, `${NAME}.entitlements`), {
      "com.apple.security.application-groups": [group],
    })
    // The plists above follow each prebuild's version. The target needs adding once.
    if (project.pbxTargetByName(NAME)) return config

    // addTarget makes the app depend on the extension only where these sections exist.
    const objects = project.hash.project.objects
    objects.PBXTargetDependency ??= {}
    objects.PBXContainerItemProxy ??= {}
    const target = project.addTarget(NAME, "app_extension", NAME, `${bundleIdentifier}.${NAME}`)
    const { uuid: groupUuid } = project.addPbxGroup(SOURCES, NAME)
    delete objects.PBXGroup[groupUuid].path
    project.addToPbxGroup(groupUuid, project.getFirstProject().firstProject.mainGroup)
    project.addBuildPhase(SOURCES, "PBXSourcesBuildPhase", "Sources", target.uuid)
    project.addBuildPhase([LIBRARY], "PBXFrameworksBuildPhase", "Frameworks", target.uuid)
    const references = project.pbxFileReferenceSection()
    for (const reference of Object.values(references)) {
      if (reference.path === LIBRARY || reference.path === `"${LIBRARY}"`) {
        reference.lastKnownFileType = "wrapper.xcframework"
      }
    }

    const list = project.pbxXCConfigurationList()[target.pbxNativeTarget.buildConfigurationList]
    for (const { value } of list.buildConfigurations) {
      Object.assign(project.pbxXCBuildConfigurationSection()[value].buildSettings, {
        APPLICATION_EXTENSION_API_ONLY: "YES",
        CODE_SIGN_ENTITLEMENTS: `${NAME}/${NAME}.entitlements`,
        CODE_SIGN_STYLE: "Automatic",
        DEVELOPMENT_TEAM: appleTeamId,
        INFOPLIST_FILE: `${NAME}/Info.plist`,
        IPHONEOS_DEPLOYMENT_TARGET: "18.4",
        SWIFT_VERSION: "5.0",
        TARGETED_DEVICE_FAMILY: '"1,2"',
      })
    }
    return config
  })

function writePlist(path, object) {
  writeFileSync(path, JSON.stringify(object))
  execFileSync("plutil", ["-convert", "xml1", path])
}
