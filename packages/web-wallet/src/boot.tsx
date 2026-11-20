// HTML entry.
//
// zone.js has to monkey-patch Promise, setTimeout and fetch before any other module evaluates, and
// static ESM imports hoist above executable code — so `main.tsx` (the app's real entry) is reached
// through a dynamic import that only runs once the patching is done. Any build without
// VITE_PROFILER folds the comparison to a literal false and drops the zone.js load out of the
// bundle — which is why the flag is spelled inline rather than imported (src/profiling/README.md).
import { isPracticeWallet } from "./platform/practiceMode"

async function boot() {
  if (
    import.meta.env.VITE_SIGNUP_DEMO === "true" &&
    (isPracticeWallet || location.pathname === "/demo-signup")
  ) {
    if (isPracticeWallet) {
      const { isolatePracticeDocument } = await import("./app/practice/isolatePracticeDocument")
      try {
        isolatePracticeDocument()
      } catch {
        document.getElementById("root")!.textContent =
          "This browser cannot isolate the practice wallet."
        return
      }
    }
    const { mountDemo } = await import("./app/practice/mountDemo/mountDemo")
    await mountDemo()
    return
  }
  console.info(`[boot] commit ${__BUILD_COMMIT__}`)
  if (import.meta.env.VITE_PROFILER === "true") {
    await import("zone.js")
    const Zone = (globalThis as typeof globalThis & { Zone?: { current: { name: string } } }).Zone
    console.info(
      "[profiler] zone.js loaded:",
      Zone?.current ? `ok (root zone: ${Zone.current.name})` : "FAILED",
    )
  }
  await import("./main")
}

void boot()
