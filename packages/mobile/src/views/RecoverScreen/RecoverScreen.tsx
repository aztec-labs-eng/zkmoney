import type { EngineDeposit } from "@obsidion/mobile-engine/protocol"
import { ScreenHeader, Text } from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { DepositExit } from "../DepositExit/DepositExit"
import { copy } from "./RecoverScreen.copy"

/** A stuck deposit, opened from its Activity row: its recovery to the connected wallet. */
export function RecoverScreen({
  engine,
  deposit,
  amount,
  wallet,
  onConnectWallet,
  onBack,
}: {
  engine: EngineClient
  deposit: EngineDeposit
  amount: string
  wallet?: string
  onConnectWallet(): void
  onBack(): void
}) {
  const recovered = deposit.stage === "recovered"
  const title = recovered ? copy.recovered.title : copy.recover.title
  const lead = recovered
    ? fill(copy.recovered.lead, { amount, target: copy.yourWallet })
    : deposit.stage === "recovering"
    ? copy.recovering.lead
    : deposit.exit?.why
  return (
    <>
      <ScreenHeader title={title} backLabel={copy.back} onBack={onBack} />
      {lead && <Text tone="secondary">{lead}</Text>}
      {!recovered && (
        <DepositExit
          engine={engine}
          deposit={deposit}
          wallet={wallet}
          onConnectWallet={onConnectWallet}
        />
      )}
    </>
  )
}
