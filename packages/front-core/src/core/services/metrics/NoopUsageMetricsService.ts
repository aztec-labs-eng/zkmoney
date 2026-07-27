import type { IUsageMetricsService } from "./types.js"

/** Inert implementation for tests, previews, and un-wired surfaces. */
export class NoopUsageMetricsService implements IUsageMetricsService {
  async isEnabled(): Promise<boolean> {
    return false
  }
  async setEnabled(): Promise<void> {}
  async resetAnonymousDeviceId(): Promise<void> {}
  record(): void {}
  notifyAppForeground(): void {}
  notifyAppBackground(): void {}
  async flush(): Promise<void> {}
  dispose(): void {}
}
