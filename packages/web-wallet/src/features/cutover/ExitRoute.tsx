/**
 * `/withdraw` on a frozen wallet: the cutover's withdrawal, from the deployment's own frozen
 * portal. The upgrade is not offered here; a frozen build has none to make.
 */
import { useNavigate } from "react-router-dom"
import { useBalance, useSavingsPosition } from "@obsidion/front-core"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { fundsLeft, sharesUsd, useFrozenFunds } from "../withdraw/frozenFunds"
import { WithdrawFlow } from "./WithdrawFlow"

export function ExitRoute() {
  const navigate = useNavigate()
  const tag = loadWalletIdentity()?.handle ?? ""
  const { walletAsset } = useBalance()
  const sharePrice = useSavingsPosition().position?.sharePrice
  // The frozen scan says what is left; the token balance stands in until it answers.
  const funds = useFrozenFunds().funds
  const spendable = funds ? fundsLeft(funds.main) : walletAsset?.balanceAtomic ?? 0n
  const savings = funds?.savings ? sharesUsd(fundsLeft(funds.savings), sharePrice) : 0n
  const home = () => navigate("/")
  return (
    <WithdrawFlow
      account={{ tag }}
      balances={{ spendable, savings }}
      networkReady={false}
      upgradeOpen={false}
      opensAt=""
      onBack={home}
      onUpgrade={home}
      onDone={home}
    />
  )
}
