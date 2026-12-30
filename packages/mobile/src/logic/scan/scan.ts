import type {
  EngineContact,
  EngineFailure,
  EngineReply,
  ScanProblem,
} from "@obsidion/mobile-engine/protocol"

/** What a code asks for that the app can't do yet. `untagged`: a saved contact with no @tag. */
export type Missing = "connect" | "untagged"

/** Where a read code takes the scanner. */
export type ScanNext =
  /** Send, with the tag in its search, which finds them and offers Send. */
  | { kind: "send"; tag: string }
  /** A saved contact's page. */
  | { kind: "contact"; contact: EngineContact }
  /** The claim sheet, on the paylink the page holds as `id`. */
  | { kind: "paylink"; id: string }
  /** The request link's sheet, on the request link the page holds as `id`. */
  | { kind: "request"; id: string }
  | { kind: "missing"; feature: Missing }
  /** `failed`: the page gave no reading at all, for `failure`. */
  | { kind: "problem"; problem: ScanProblem | "failed"; failure?: EngineFailure }

/** Where the page's reading of a scanned or pasted text takes the scanner. */
export function afterScan(
  reply: EngineReply<"readScan">,
  contacts: readonly EngineContact[],
): ScanNext {
  if (!reply.ok) return { kind: "problem", problem: "failed", failure: reply.failure }
  const reading = reply.value
  switch (reading.kind) {
    case "searchTag":
      return { kind: "send", tag: reading.tag }
    case "pay":
      return { kind: "send", tag: reading.tag }
    case "contact": {
      const contact = contacts.find(({ tag }) => tag === reading.id)
      return contact ? { kind: "contact", contact } : { kind: "missing", feature: "untagged" }
    }
    case "paylink":
    case "request":
      return { kind: reading.kind, id: reading.id }
    case "connect":
      return { kind: "missing", feature: "connect" }
    // The app has no split link's sheet, so the scanner says it can't use the code.
    case "split":
      return { kind: "problem", problem: "unsupported" }
    case "error":
      return { kind: "problem", problem: reading.reason }
  }
}

/** expo-camera's answer about the camera permission. */
export interface CameraPermission {
  status: "granted" | "denied" | "undetermined"
  canAskAgain: boolean
}

/**
 * What the camera can do: wait for the user's answer, scan, ask again (Android, until the user
 * says never), send them to Settings, or nothing, on a phone with no camera the app can open.
 */
export type CameraStep = "asking" | "live" | "allow" | "settings" | "none"

export function cameraStep(permission: CameraPermission | null, broken: boolean): CameraStep {
  if (broken) return "none"
  if (!permission || permission.status === "undetermined") return "asking"
  if (permission.status === "granted") return "live"
  return permission.canAskAgain ? "allow" : "settings"
}
