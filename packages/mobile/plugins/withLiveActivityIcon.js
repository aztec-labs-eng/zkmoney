const { execFileSync } = require("node:child_process")
const { mkdirSync, writeFileSync } = require("node:fs")
const { join } = require("node:path")
const { withXcodeProject } = require("expo/config-plugins")

const TARGET = "ExpoWidgetsTarget"
const CATALOG = "WidgetAssets.xcassets"
/** The image's name in the widget's asset catalog, which `LiveActivityWidget.tsx` draws. */
const NAME = "LiveActivityIcon"
/** The largest the widget draws the icon, in points. */
const LARGEST = 44

/**
 * iOS: the app icon in an asset catalog of the Live Activity's widget extension, which expo-widgets
 * makes without one. An extension reads images only from its own bundle.
 */
module.exports = (config, { icon }) =>
  withXcodeProject(config, (config) => {
    const { projectRoot, platformProjectRoot } = config.modRequest
    const project = config.modResults
    const named = (name) => [name, `"${name}"`]
    const target = named(TARGET).map((name) => project.findTargetKey(name)).find(Boolean)
    const group = named(TARGET).map((name) => project.findPBXGroupKey({ name })).find(Boolean)
    if (!target || !group) throw new Error(`expo-widgets made no ${TARGET} target: list withLiveActivityIcon before expo-widgets`)

    const imageset = join(platformProjectRoot, TARGET, CATALOG, `${NAME}.imageset`)
    mkdirSync(imageset, { recursive: true })
    const info = { author: "xcode", version: 1 }
    writeFileSync(join(platformProjectRoot, TARGET, CATALOG, "Contents.json"), JSON.stringify({ info }))
    const images = [2, 3].map((scale) => {
      const filename = `${NAME}@${scale}x.png`
      const size = String(LARGEST * scale)
      execFileSync("sips", ["-Z", size, join(projectRoot, icon), "--out", join(imageset, filename)], { stdio: "ignore" })
      return { filename, idiom: "universal", scale: `${scale}x` }
    })
    writeFileSync(join(imageset, "Contents.json"), JSON.stringify({ images, info }))

    // Not pbxResourcesBuildPhaseObj, which falls back to the app's own phase when the target has none.
    if (!project.buildPhase("Resources", target)) {
      project.addBuildPhase([], "PBXResourcesBuildPhase", "Resources", target)
    }
    project.addResourceFile(CATALOG, { target, lastKnownFileType: "folder.assetcatalog" }, group)
    return config
  })
