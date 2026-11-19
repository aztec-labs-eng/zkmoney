// App Clip spike (capy/app-clip-spike, AZT-276): links the app's pods into the React Native App
// Clip target that @bacons/apple-targets adds from targets/clip.
const { withPodfile } = require("expo/config-plugins")
const { readFileSync } = require("node:fs")
const { resolve } = require("node:path")

const MARK = "# App Clip spike: the React Native clip's pods"

module.exports = (config) =>
  withPodfile(config, (config) => {
    if (config.modResults.contents.includes(MARK)) return config
    const pods = readFileSync(
      resolve(config.modRequest.projectRoot, "plugins/appClipPods.rb"),
      "utf8",
    )
    config.modResults.contents += `\n${MARK}\ntarget 'clip' do\n${pods}end\n`
    return config
  })
