import { registerRootComponent } from "expo"

// Loads Aztec's stack, then the wallet engine and the app, or the smoke screen with
// EXPO_PUBLIC_RN_SMOKE, showing each step and any error on screen.
registerRootComponent(require("./src/boot/StackBoot").default)
