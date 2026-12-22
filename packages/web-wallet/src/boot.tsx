async function boot() {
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
