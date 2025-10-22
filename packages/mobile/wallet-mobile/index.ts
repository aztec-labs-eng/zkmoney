import { registerRootComponent } from "expo"

// @ts-ignore – debug only
// const _PR = require("react-native/Libraries/Utilities/PixelRatio")
// console.log("[debug] PixelRatio typeof:", typeof _PR, "keys:", _PR && Object.keys(_PR))

import App from "./App"

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App)

// export const App: React.FC = () => {
//   return "Hello World"
// }

registerRootComponent(App)
