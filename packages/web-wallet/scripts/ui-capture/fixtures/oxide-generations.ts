import { WalletError } from "@obsidion/core/errors"
import type { OxideIdentityDeps } from "@obsidion/front-core"
import * as actual from "../../../../front-core/src/engine/page/oxideGenerations"
export * from "../../../../front-core/src/engine/page/oxideGenerations"

// The backup fixture resolves the identity itself, so nothing reads these.
const unread = new Proxy(
  {},
  {
    get: (_target, key) => {
      if (key === "then") return undefined
      throw new WalletError("invariant", "A backup capture read the identity generations")
    },
  },
) as OxideIdentityDeps

// Front-core's page imports this module, so the backup fixture, which imports front-core, loads on the first read.
export const loadOxideGenerations: typeof actual.loadOxideGenerations = async (...args) =>
  (await import("./backup-passkey")).backupFixture() ? unread : actual.loadOxideGenerations(...args)
