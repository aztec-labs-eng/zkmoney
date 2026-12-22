import { createDemoMode, type DemoMode } from "../../src/dev/demoFlag"

const SUITE_DEMO = Symbol.for("zk.money/test-demo")

export function testDemo(): DemoMode {
  const holder = globalThis as { [SUITE_DEMO]?: DemoMode }
  return (holder[SUITE_DEMO] ??= createDemoMode())
}
