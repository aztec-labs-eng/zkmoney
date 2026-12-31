import { configureReanimatedLogger, ReanimatedLogLevel } from "react-native-reanimated"
import { view } from "./storybook.requires"

// Storybook's navigator sheet (@gorhom/bottom-sheet) passes Reanimated hooks dependencies, which
// Reanimated 4 warns about on native. The wallet itself runs no Reanimated.
configureReanimatedLogger({ level: ReanimatedLogLevel.error })

const StorybookUIRoot = view.getStorybookUI({ shouldPersistSelection: false })

export default StorybookUIRoot
