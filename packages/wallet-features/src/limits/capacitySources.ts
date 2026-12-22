import type {
  PortalCapacityKey,
  SipaCapacityKey,
  TargetCapacity,
} from "@obsidion/front-core/headless"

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

export function sourceFromSipaKey(
  key: SipaCapacityKey | undefined,
  retry: () => void,
): CapacitySource {
  if (key?.status === "known") return { kind: "key", key: key.key }
  if (key?.status === "pending") return { kind: "pending" }
  if (key?.status === "unknown" && key.retryable) return { kind: "unresolved", retry }
  return { kind: "unresolved" }
}
