/**
 * Sentinel for `oxide.expectedEntryTimestamp`: the field is required, and the epoch instant is the
 * defined value for "no producer has recorded a pin yet". Readers report it informationally
 * instead of comparing — a hand-authored document cannot know the publish-stamp of an entry that
 * has aged out of the manifest, and refusing to validate would just push authors to invent one.
 */
export const ENTRY_TIMESTAMP_SENTINEL = "1970-01-01T00:00:00Z"

export function isEntryTimestampSentinel(value: string): boolean {
  return Date.parse(value) === 0
}
