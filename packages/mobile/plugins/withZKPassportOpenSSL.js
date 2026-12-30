const { withXcodeProject } = require("expo/config-plugins")

const NAME = "ZKPassportOpenSSL.framework"
const PHASE = "Embed ZKPassport OpenSSL"

/**
 * MOB-283 spike, never merged: copies the OpenSSL library of ZKPassport's chip reader into the app.
 * Xcode embeds a Swift package's dynamic framework only for the app's own packages, not a pod's, so
 * the app closes at launch without it.
 */
module.exports = (config) =>
  withXcodeProject(config, (config) => {
    const project = config.modResults
    const objects = project.hash.project.objects
    const named = Object.values(objects.PBXCopyFilesBuildPhase ?? {})
    if (named.some((phase) => phase.name === `"${PHASE}"`)) return config
    const app = project.getTarget("com.apple.product-type.application")
    const { buildPhase } = project.addBuildPhase(
      [],
      "PBXCopyFilesBuildPhase",
      PHASE,
      app.uuid,
      "frameworks",
    )
    const fileRef = project.generateUuid()
    objects.PBXFileReference[fileRef] = {
      isa: "PBXFileReference",
      lastKnownFileType: "wrapper.framework",
      path: NAME,
      sourceTree: "BUILT_PRODUCTS_DIR",
    }
    objects.PBXFileReference[`${fileRef}_comment`] = NAME
    const buildFile = project.generateUuid()
    const comment = `${NAME} in ${PHASE}`
    objects.PBXBuildFile[buildFile] = {
      isa: "PBXBuildFile",
      fileRef,
      fileRef_comment: NAME,
      settings: { ATTRIBUTES: ["CodeSignOnCopy", "RemoveHeadersOnCopy"] },
    }
    objects.PBXBuildFile[`${buildFile}_comment`] = comment
    buildPhase.files.push({ value: buildFile, comment })
    return config
  })
