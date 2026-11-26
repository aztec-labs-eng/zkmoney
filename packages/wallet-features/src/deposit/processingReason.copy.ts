/**
 * The words for why a funded deposit waits for its sweep, one wording per reason, so the activity
 * row, the detail sheet and the notification agree.
 */
export default {
  "capacity": { headline: "Waiting for network capacity", short: "Waiting for capacity" },
  "ceiling": { headline: "Too large for network capacity", short: "Too large to process" },
  "operation-cap": { headline: "Too large for one deposit", short: "Too large to process" },
  "processing": { headline: "Waiting for processing", short: "Waiting for processing" },
  "checking": { headline: "Checking deposit status", short: "Checking status" },
  "unavailable": { headline: "Reason unavailable", short: "Reason unavailable" },
} as const
