export const SECONDS_PER_DAY = 86_400n;

export function dayFromTimestamp(timestamp: bigint): number {
  return Number(timestamp / SECONDS_PER_DAY);
}
