import { useEffect, useMemo } from "react"
import { useNavigate } from "react-router-dom"
import {
  BASE_RPC_URL,
  cashOutListedUsdc,
  peerCashEstimates,
  useContractServiceContext,
  useResource,
  useScreener,
  useStore,
} from "@obsidion/front-core"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { fireEvent } from "../../../lib/analytics"
import { useSession } from "../../../platform/session"
import { useBack } from "../../../ui/hooks"
import { CASH_OUT_APPS, MIN_CASH_OUT_DAI, startCashOut } from "../../peer/peerCash"
import { CashOutSheet } from "./CashOutSheet"

/** The cash-out sheet over the method step, wired to the session's account and its cash-outs. */
export function WithdrawCashOutScreen() {
  const navigate = useNavigate()
  const close = useBack("/withdraw")
  const session = useSession()
  const wallet = useResource(session.wallet)
  const account = useResource(session.account)
  const tokenService = useResource(session.token)
  const { contractService } = useContractServiceContext()
  const balances = useStore(session.balances.view)
  const screener = useScreener()
  const cashOuts = useStore(session.cashOuts.view)
  const estimates = useMemo(() => peerCashEstimates(BASE_RPC_URL), [])

  useEffect(() => {
    fireEvent("withdraw_opened", { method: "peer_cash" })
  }, [])

  return (
    <CashOutSheet
      apps={CASH_OUT_APPS}
      balance={balances.main?.atomic}
      minimum={MIN_CASH_OUT_DAI}
      cashOuts={[...cashOuts.records].sort((a, b) => b.createdAt - a.createdAt)}
      listed={(amount) => cashOutListedUsdc(amount, WITHDRAW_RELAYER_TIP)}
      estimate={estimates.estimate}
      start={async (amount, payouts, onStage) => {
        if (!wallet || !account || !tokenService || !contractService) {
          throw new WalletError("unknown", "The wallet is still loading")
        }
        await startCashOut(
          { wallet, account, tokenService, contractService, screener },
          amount,
          payouts,
          onStage,
        )
        void session.wake(session.tasks.withdrawalTracker)
      }}
      stop={(id) => void session.cashOuts.apply(id, { type: "stop" })}
      onClose={() => (cashOuts.records.length ? navigate("/") : close())}
    />
  )
}
