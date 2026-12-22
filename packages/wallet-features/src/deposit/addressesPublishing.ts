import type { BroadcastJob } from "@obsidion/front-core/headless"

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
