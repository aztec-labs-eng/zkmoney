import { PrimaryGradientButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { parseAccountAddress } from "@obsidion/wallet-features/card/cardAddress"
import type { CardVault } from "@obsidion/sdk"
import { useState } from "react"
import { useCard } from "./CardProvider"
import { CardScreen, ErrorNote, Field, Note, Row, useAction } from "./cardParts"

/**
 * Recovery (UFR 21-22). A new device finds the Vaults from the master secret by index. After a passkey change, the
 * old account, or the recovery key, hands the Vault to the new account. The change applies after a delay, and the
 * card keeps working during the wait.
 */
export function RecoveryScreen() {
  const { port, overview, reload } = useCard()
  const vault = overview.status === "ready" ? overview.value.vault : undefined
  const [found, setFound] = useState<CardVault[] | undefined>()
  const [address, setAddress] = useState("")

  const find = useAction(async () => {
    setFound(await port.discover())
  }, reload)
  const target = parseAccountAddress(address)
  const change = useAction(async (byRecovery: boolean) => {
    if (!vault || !target) return
    await port.changeController(vault, target, { byRecovery })
    setAddress("")
  }, reload)

  return (
    <CardScreen title={copy.recovery.title}>
      <h3>{copy.recovery.findTitle}</h3>
      <p>{copy.recovery.findNote}</p>
      <ErrorNote message={find.error} />
      <PrimaryGradientButton
        title={copy.recovery.find}
        buttonStyle="secondary"
        isLoading={find.busy}
        onClick={() => void find.run()}
        testId="card-recovery-find"
      />
      {found && found.length === 0 && <Note testId="card-recovery-none">{copy.recovery.none}</Note>}
      {found?.map((v) => (
        <Row
          key={v.index}
          label={`${copy.recovery.found} #${v.index}`}
          value={v.address.toString()}
          testId={`card-vault-${v.index}`}
        />
      ))}
      <h3>{copy.recovery.controllerTitle}</h3>
      <p>{copy.recovery.controllerNote}</p>
      <Field
        label={copy.recovery.newController}
        value={address}
        onChange={setAddress}
        testId="card-controller-input"
      />
      {address.trim() !== "" && !target && (
        <Note testId="card-controller-invalid">{copy.invalidAddress}</Note>
      )}
      <ErrorNote message={change.error} />
      {change.done && <Note testId="card-controller-sent">{copy.recovery.sent}</Note>}
      <PrimaryGradientButton
        title={copy.recovery.byOld}
        isDisabled={!vault || !target}
        isLoading={change.busy}
        onClick={() => void change.run(false)}
        testId="card-controller-old"
      />
      <PrimaryGradientButton
        title={copy.recovery.byRecovery}
        buttonStyle="secondary"
        isDisabled={!vault || !target}
        isLoading={change.busy}
        onClick={() => void change.run(true)}
        testId="card-controller-recovery"
      />
    </CardScreen>
  )
}
