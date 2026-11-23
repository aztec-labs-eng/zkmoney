/**
 * Maps the capacity bucket a surface already knows onto an About limits source. The address surfaces
 * name it with `useTargetCapacity`; a recorded deposit's sheets take it from the processing observer.
 * Neither mapping derives a key or falls back to the active deployment.
 */
import type {
  PortalCapacityKey,
  SipaCapacityKey,
  TargetCapacity,
} from "@obsidion/front-core/headless"

/**
 * Which capacity bucket the sheet shows. `active`: the bucket new deposits of `token`'s row fund. `key`: the bucket a
 * recorded deposit was made to. `pending`: that bucket is still being named. `unresolved`: it is not
 * known; `retry` re-reads it through the context that owns the record, and is omitted when no read
 * can name it.
 */
export type CapacitySource =
  | { kind: "active"; token?: string }
  | { kind: "key"; key: PortalCapacityKey }
  | { kind: "pending" }
  | { kind: "unresolved"; retry?: () => void }

export function sourceFromTarget(
  capacity: Pick<TargetCapacity, "resolution" | "key" | "retry">,
): CapacitySource {
  switch (capacity.resolution) {
    case "resolved":
      return capacity.key ? { kind: "key", key: capacity.key } : { kind: "pending" }
    case "pending":
      return { kind: "pending" }
    case "failed":
      return { kind: "unresolved", retry: capacity.retry }
    case "missing":
      return { kind: "unresolved" }
  }
}

/** `key` is undefined before the observer exists (boot, plain demo); that is not a known bucket. */
export function sourceFromSipaKey(
  key: SipaCapacityKey | undefined,
  retry: () => void,
): CapacitySource {
  if (key?.status === "known") return { kind: "key", key: key.key }
  if (key?.status === "pending") return { kind: "pending" }
  if (key?.status === "unknown" && key.retryable) return { kind: "unresolved", retry }
  return { kind: "unresolved" }
}
