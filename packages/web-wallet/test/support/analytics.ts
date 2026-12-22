import { createAnalytics, type Analytics } from "../../src/lib/analytics"
import { captureLanding, type Landing } from "../../src/lib/trafficSource"
import { testDemo } from "./demo"

const SUITE_ANALYTICS = Symbol.for("zk.money/test-analytics")

const UNTAGGED: Landing = {
  attribution: () => ({ channel: "none", source: "direct" }),
  withSource: (url) => url,
  stamp: () => {},
  markTicket: () => {},
}

export function testAnalytics(): Analytics {
  const holder = globalThis as { [SUITE_ANALYTICS]?: Analytics }
  return (holder[SUITE_ANALYTICS] ??= createAnalytics(
    typeof window === "undefined" ? UNTAGGED : captureLanding(Date.now()),
    testDemo(),
  ))
}
