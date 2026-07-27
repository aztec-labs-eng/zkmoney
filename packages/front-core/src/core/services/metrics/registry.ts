import { NoopUsageMetricsService } from "./NoopUsageMetricsService.js"
import type { IUsageMetricsService } from "./types.js"

// App-wide accessor in the GlobalEventEmitter style: the app wires the real
// service at boot; everything else stays on the inert default, so tests,
// previews, and un-wired surfaces can never emit.
let current: IUsageMetricsService = new NoopUsageMetricsService()

export function setUsageMetricsService(service: IUsageMetricsService): void {
  current = service
}

export function usageMetrics(): IUsageMetricsService {
  return current
}
