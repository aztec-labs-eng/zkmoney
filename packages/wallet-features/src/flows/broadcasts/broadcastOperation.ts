import type { SipaBroadcast } from "@obsidion/front-core/headless"

export const broadcastOperation = (job: Pick<SipaBroadcast, "source">) => ({
  flow: "deposit",
  summary: job.source.type === "rotation" ? "Backup passkey" : "Deposit address",
  background: true,
})
