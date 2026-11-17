// Metro's transformer while Storybook is on. A component's doc, `design/mobile/docs/<Name>.md`, becomes a
// module whose export is its text, which the overview shows beside the component's stories. Every
// other file goes to Expo's transformer unchanged.
const expo = require(require.resolve("@expo/metro-config/babel-transformer", {
  paths: [require.resolve("expo/package.json")],
}))

module.exports = {
  ...expo,
  transform: (props) =>
    expo.transform(
      props.filename.endsWith(".md")
        ? { ...props, src: `module.exports = ${JSON.stringify(props.src)}` }
        : props,
    ),
}
