import type { Session } from "@obsidion/front-core"

/** Whether the device's committed account is still `own`'s, so work begun under it may write. */
export const stillCommitted = (own: Pick<Session, "device" | "namespace">): boolean =>
  own.device.get().storageId === own.namespace.id
