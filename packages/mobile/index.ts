import { registerRootComponent } from "expo"

// EXPO_PUBLIC_RN_SMOKE runs Aztec's stack in Hermes, in place of the wallet.
if (process.env.EXPO_PUBLIC_RN_SMOKE === "true") {
  registerRootComponent(require("./src/smoke/SmokeBoot").default)
} else {
  require("./src/engine/hermesEngine")
    .startHermesEngine()
    .catch((e: unknown) => console.error("[engine] did not start", e))
  registerRootComponent(require("./App").default)
}
