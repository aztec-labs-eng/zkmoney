import type { AccountRecordState, ObsidionAccount } from "@obsidion/sdk"
import type { Query, QueryFactory } from "../runtime/query"
import type { Service } from "../runtime/service"

/** How the account's L1 metadata record names it, read once a session for every reader. */
export const metadataRecordStates = (
  query: QueryFactory,
  account: Service<ObsidionAccount>,
  read: (account: ObsidionAccount) => Promise<AccountRecordState>,
): Query<[], AccountRecordState> =>
  query<[], AccountRecordState>("metadataRecordState", {
    load: async (signal) => read(await account.ready(signal)),
  })
