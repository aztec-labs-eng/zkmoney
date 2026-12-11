import { createAnalytics, type Analytics } from "../../src/lib/analytics"
import { captureLanding, type Landing } from "../../src/lib/trafficSource"
import { testDemo } from "./demo"

/** Survives a suite that imports the wallet's modules afresh, as the page core does. */
const SUITE_ANALYTICS = Symbol.for("zk.money/test-analytics")

/** A node suite has no address bar, so its landing is untagged and changes nothing. */
const UNTAGGED: Landing = {
  attribution: () => ({ channel: "none", source: "direct", campaign: "none" }),
  withSource: (url) => url,
  stamp: () => {},
  markTicket: () => {},
}

/**
 * The suite's analytics, built on first use: the one its page holds and its roots provide, as the
 * wallet entry's are. A suite that asserts a send spies on the member it calls.
 */
export function testAnalytics(): Analytics {
  const holder = globalThis as { [SUITE_ANALYTICS]?: Analytics }
  return (holder[SUITE_ANALYTICS] ??= createAnalytics(
    typeof window === "undefined" ? UNTAGGED : captureLanding(Date.now()),
    testDemo(),
  ))
}
