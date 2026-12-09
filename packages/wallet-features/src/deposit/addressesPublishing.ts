import type { BroadcastJob } from "@obsidion/front-core/headless"

/**
 * Addresses the user was shown that nobody funded and whose broadcast has not landed. One that
 * failed more than once is left out, so a broadcast that keeps failing cannot hold the sheet.
 */
export function addressesPublishing(jobs: readonly BroadcastJob[]): number {
  return jobs.filter(
    (job) =>
      job.kind === "deposit" &&
      job.source.type === "slot" &&
      job.state !== "landed" &&
      job.fundedAt === undefined &&
      job.failures < 2,
  ).length
}
