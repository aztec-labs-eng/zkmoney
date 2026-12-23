export default {
  /** The operation that publishes a split bill, after its verb, as "Creating $186.00 split link". */
  summary: "{total} split link",
  /** The operation that tells a split's payers, after its verb, as "Requesting $186.00 from 12 people". */
  // Proposed.
  sharesSummary: "{total} from {count} people",
} as const
