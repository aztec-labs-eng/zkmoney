import { createDemoMode, type DemoMode } from "../../src/dev/demoFlag"

/** Survives a suite that imports the wallet's modules afresh, as the page core does. */
const SUITE_DEMO = Symbol.for("zk.money/test-demo")

/**
 * The suite's demo switch, built on first use: the one its page, its analytics and its roots hold,
 * as the wallet entry's are. A suite with no `?demo` in its address runs the real app.
 */
export function testDemo(): DemoMode {
  const holder = globalThis as { [SUITE_DEMO]?: DemoMode }
  return (holder[SUITE_DEMO] ??= createDemoMode())
}
