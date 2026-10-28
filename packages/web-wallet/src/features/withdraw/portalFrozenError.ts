export const FROZEN_COPY = {
  title: "zk.money is down for its upgrade",
  message: "Your funds are safe. You can still withdraw with your own wallet.",
}

/** The pinned portal read frozen just before a send, so the send was refused. */
export class PortalFrozenError extends Error {
  constructor() {
    super(FROZEN_COPY.message)
    this.name = "PortalFrozenError"
  }
}
