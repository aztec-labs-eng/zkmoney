import { WalletError } from "@obsidion/core/errors"
import type { OxideIdentityDeps } from "@obsidion/front-core"
import * as actual from "../../../../front-core/src/engine/page/oxideGenerations"
export * from "../../../../front-core/src/engine/page/oxideGenerations"

const unread = new Proxy(
  {},
  {
    get: (_target, key) => {
      if (key === "then") return undefined
      throw new WalletError("invariant", "A backup capture read the identity generations")
    },
  },
) as OxideIdentityDeps

export const loadOxideGenerations: typeof actual.loadOxideGenerations = async (...args) =>
  (await import("./backup-passkey")).backupFixture() ? unread : actual.loadOxideGenerations(...args)
