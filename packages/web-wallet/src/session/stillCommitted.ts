import type { Session } from "@obsidion/front-core"

export const stillCommitted = (own: Pick<Session, "device" | "namespace">): boolean =>
  own.device.get().storageId === own.namespace.id
