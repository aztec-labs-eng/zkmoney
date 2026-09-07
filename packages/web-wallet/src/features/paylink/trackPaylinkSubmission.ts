import {
  provingProgress,
  ProvingStage,
  type ProvingProgressEvent,
} from "@obsidion/proving-progress"
import type { WithdrawalStorage } from "@obsidion/front-core"
import type { Hex } from "viem"

/** Persist the proven hash before broadcast, so a lost receipt cannot invite another burn. */
export function trackPaylinkSubmission(
  store: WithdrawalStorage,
  localId: string,
  operationId: string,
) {
  let txHash: Hex | undefined
  let write = Promise.resolve()
  const onMining = (event: ProvingProgressEvent) => {
    if (event.operationId !== operationId || event.stage !== ProvingStage.Mining || !event.txHash)
      return
    txHash = event.txHash as Hex
    write = store.patch(localId, { phase: "submitting", l2TxHash: txHash }).then(() => {})
    void write.catch(() => {})
  }
  provingProgress.on("stage-start", onMining)
  return {
    get txHash() {
      return txHash
    },
    async stop() {
      provingProgress.off("stage-start", onMining)
      await write
    },
  }
}
