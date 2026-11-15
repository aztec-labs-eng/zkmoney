import { LogBox } from "react-native"
import { view } from "./storybook.requires"

// @gorhom/bottom-sheet, under Storybook's navigator, passes Reanimated hooks dependencies that
// Reanimated 4 ignores on native and warns about.
LogBox.ignoreLogs(["Dependencies should only be used on the web"])

const StorybookUIRoot = view.getStorybookUI({ shouldPersistSelection: false })

export default StorybookUIRoot
