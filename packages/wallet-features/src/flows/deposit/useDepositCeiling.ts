import type { Address } from "viem"
import {
  selectVerifiedRoutes,
  UNREAD,
  type ChainFacts,
  type SipaDeposit,
  type VerifiedPage,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useRowTxAmountCap } from "../token/useTxAmountCap"
import { selectDepositCeiling, type DepositCeiling } from "./depositCeiling"

/**
 * What `record`'s copy measures it against: a verified deposit's own ceiling, else the row's cap.
 * `decimals` are the row token's.
 */
export function useDepositCeiling(
  session: Parameters<typeof useRowTxAmountCap>[0] & {
    page: VerifiedPage & { chain: Pick<ChainFacts, "maxParts"> }
  },
  record: Pick<SipaDeposit, "verified">,
  rowToken: string | undefined,
  decimals: number | undefined,
): DepositCeiling {
  const { chain, config } = session.page
  const rowCap = useRowTxAmountCap(session, rowToken)
  const deployment = useStore(record.verified ? chain.oxideDeployment : UNREAD)
  const routes =
    deployment.status === "ready"
      ? selectVerifiedRoutes(deployment.value.deployment, config.features.verifiedDeposits)
      : null
  const maxParts = useStore(routes ? chain.maxParts(routes.bridge.portal as Address) : UNREAD)
  const verified =
    routes && maxParts.status === "ready"
      ? { tierLimit: BigInt(routes.bridge.verification.depositLimit), maxParts: maxParts.value }
      : undefined
  return selectDepositCeiling(record, rowCap, decimals, verified)
}
