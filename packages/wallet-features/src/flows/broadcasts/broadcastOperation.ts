import type { SipaBroadcast } from "@obsidion/front-core/headless"

/** The Operation a SIPA broadcast's attempts run as: background, so nothing lists it. */
export const broadcastOperation = (job: Pick<SipaBroadcast, "source">) => ({
  flow: "deposit",
  summary: job.source.type === "rotation" ? "Backup passkey" : "Deposit address",
  background: true,
})
