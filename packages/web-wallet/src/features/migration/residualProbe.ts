import type { Query, QueryFactory, Service } from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import type { Session } from "../../session/session"
import { probeAccountResiduals, type ProbeSession } from "./probeAccountResiduals"

/** What the account still holds on retired deployments; null when the probe read nothing. */
export type ResidualScan = Awaited<ReturnType<typeof probeAccountResiduals>>

/** The upgrade check's probe of the old versions, by the account's name. */
export const residualProbes = (
  query: QueryFactory,
  own: ProbeSession & Pick<Session, "wallet"> & { account: Service<ObsidionAccount> },
): Query<[handle: string | undefined], ResidualScan> =>
  query<[string | undefined], ResidualScan>("residualProbe", {
    load: async (handle, signal) =>
      probeAccountResiduals(
        own,
        await own.wallet.ready(signal),
        await own.account.ready(signal),
        handle,
      ),
  })
