/**
 * Withdraw on a deployment whose portal is frozen: refunds all the account's funds to the user's own
 * L1 wallet, which sends each refund itself. There is no amount to choose.
 */
import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { isAddress, type Address } from "viem"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { usdAtomicFloor } from "../../ui/format"
import { useScreenedAddress } from "../../ui/screening"
import { SAVINGS_ASSET } from "../savings/savingsGateway"
import { useFrozenExit } from "./useFrozenExit"
import { ExitWalletRow } from "./ExitWalletRow"
import {
  Eyebrow,
  FrozenExitApprove,
  FrozenExitCard,
  FrozenExitDoneCard,
  FrozenExitPreparing,
  FrozenWalletRoute,
  HashRows,
  HowToSend,
  Lead,
  step,
  TextButton,
  Title,
} from "./frozenExitParts"

export function FrozenExitScreen() {
  const config = getConfig()
  const navigate = useNavigate()
  const exit = useFrozenExit()
  const {
    l1,
    bridgeMode,
    portalFrozen,
    funds,
    failed,
    rescan,
    shareUsd,
    refundable,
    stage,
    sent,
    done,
  } = exit
  const [destination, setDestination] = useState("")

  // The desktop helper page picks its account after the refund is proven, so the user names it and
  // the helper refuses any other payer.
  const to = bridgeMode
    ? isAddress(destination)
      ? (destination as Address)
      : null
    : l1.wrongChain
    ? null
    : l1.account
  const screening = useScreenedAddress(to, "withdraw")
  const ready = !!exit.chain && !!to && screening.cleared && refundable
  const home = () => navigate("/")
  const submit = () => to && void exit.submit(to)

  if (done) return <FrozenExitDoneCard done={done} onClose={home} />
  if (stage === "proving") return <FrozenExitPreparing sent={sent} bridgeMode={bridgeMode} />
  if (stage) return <FrozenExitApprove stage={stage} sent={sent} bridgeMode={bridgeMode} />

  const connect = !bridgeMode && (!l1.account || l1.wrongChain)
  return (
    <FrozenExitCard>
      <Eyebrow>{step(1)}</Eyebrow>
      <Title>Review your withdrawal</Title>
      <Lead>
        Everything moves at once. The gas is paid in ETH from your wallet. Large balances need more
        than one transfer.
      </Lead>
      <HowToSend />
      <FrozenWalletRoute
        bridgeMode={bridgeMode}
        wallet={<ExitWalletRow l1={l1} chainName={config.l1Chain.name} />}
        destination={destination}
        onDestination={setDestination}
        to={to}
        screening={screening}
        status={
          !portalFrozen
            ? "Waiting for network"
            : funds
            ? undefined
            : failed
            ? "Couldn't find your funds"
            : "Finding your funds…"
        }
        funds={funds}
        shareUsd={shareUsd}
        savingsSymbol={SAVINGS_ASSET}
      />
      {sent && (
        <>
          <p className="ww-sheet__note">
            {usdAtomicFloor(sent.refunded)} already sent. Withdraw again to send the rest.
          </p>
          <HashRows hashes={sent.hashes} />
        </>
      )}
      {failed ? (
        <PrimaryGradientButton
          title="Try again"
          onClick={rescan}
          style={{ width: "100%", height: 48 }}
        />
      ) : connect ? (
        <PrimaryGradientButton
          title={l1.account ? `Switch to ${config.l1Chain.name}` : "Connect your wallet"}
          isDisabled={l1.connecting}
          onClick={() => void (l1.account ? l1.switchNetwork() : l1.connect())}
          style={{ width: "100%", height: 48 }}
        />
      ) : (
        <PrimaryGradientButton
          title="Confirm withdrawal"
          isDisabled={!ready}
          onClick={submit}
          style={{ width: "100%", height: 48 }}
        />
      )}
      <TextButton onClick={home}>Back</TextButton>
    </FrozenExitCard>
  )
}
