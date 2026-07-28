/** Date the header countdown counts down to. Override per deploy with VITE_LAUNCH_AT (ISO 8601). */
export const LAUNCH_AT = new Date(import.meta.env.VITE_LAUNCH_AT ?? "2026-08-11T00:00:00Z")

/**
 * Placeholder signup total for the "people joined" line. There is no waitlist
 * service yet; swap for the live count once one exists.
 */
export const WAITLIST_COUNT = 12432
