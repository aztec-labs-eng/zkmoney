/**
 * The wallet a manual withdrawal exit sends from: connect, switch network, or name the connected
 * account, so the user sees who submits (and, on a paylink recovery, who must sign) before they
 * press. The connected row opens the account modal, the way to a different account.
 */
import { RowChevron } from "@zkmoney/design-system"
import connectIcon from "../../assets/deposit/eth-fill.svg"
import { shortL1Addr } from "../parts/format"
import type { useL1Wallet } from "../../session/useL1Wallet"
import { fmt } from "../../lib/fmt"
import copy from "@zkmoney/wallet-features/withdraw/ExitWalletRow.copy"

type ExitWallet = Pick<
  ReturnType<typeof useL1Wallet>,
  "account" | "walletName" | "connecting" | "wrongChain" | "connect" | "switchNetwork"
>

export function ExitWalletRow({ l1, chainName }: { l1: ExitWallet; chainName: string }) {
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-deposit__connect"
      disabled={l1.connecting}
      onClick={() => void (l1.account && l1.wrongChain ? l1.switchNetwork() : l1.connect())}
    >
      <span className="ww-deposit__connect-icon">
        <img src={connectIcon} alt="" width={24} height={24} />
      </span>
      <span className="ww-deposit__connect-text">
        <b>
          {!l1.account
            ? copy.connect
            : l1.wrongChain
            ? fmt(copy.switchTo, { chain: chainName })
            : copy.connected}
        </b>
        <span>
          {l1.account
            ? fmt(copy.account, {
                wallet: l1.walletName ?? copy.wallet,
                address: shortL1Addr(l1.account),
              })
            : copy.wallets}
        </span>
      </span>
      <RowChevron />
    </button>
  )
}
