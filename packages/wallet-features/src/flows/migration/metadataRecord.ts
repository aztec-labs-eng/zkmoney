import {
  task,
  type Milestones,
  type Query,
  type QueryFactory,
  type Service,
  type Task,
} from "@obsidion/front-core/headless"
import type { AccountRecordState, ObsidionAccount } from "@obsidion/sdk"

export const metadataRecordStates = (
  query: QueryFactory,
  account: Service<ObsidionAccount>,
  read: (account: ObsidionAccount) => Promise<AccountRecordState>,
): Query<[], AccountRecordState> => {
  const needs = { account }
  return query<[], AccountRecordState, typeof needs>("metadataRecordState", {
    needs,
    load: (_signal, { account }) => read(account),
  })
}

export function oldVersionsByRecord(deps: {
  account: Service<ObsidionAccount>
  record: Query<[], AccountRecordState>
  milestones: Pick<Milestones, "mark">
}): Task {
  return task("oldVersionsByRecord", {
    needs: { account: deps.account },
    every: "once",
    run: async ({ signal }) => {
      if ((await deps.record().read(signal)) === "current") deps.milestones.mark("oldVersionsRead")
    },
  })
}
