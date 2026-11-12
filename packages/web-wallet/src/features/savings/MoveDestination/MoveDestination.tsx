import { HoldingSelect } from "@obsidion/web-ds"
import { PickerList } from "../../../ui/PickerList/PickerList"
import type { HoldingRowView } from "../holdingRows"
import { VaultCard, vaultPickerItem } from "../MoveVault/MoveVault"
import copy from "./MoveDestination.copy"
import styles from "./MoveDestination.module.css"

/** The picker's id for Main Account; a holding id never takes it. */
const MAIN = "main"

const mainCoin = (
  <span className={styles.main} aria-hidden>
    {copy.mainInitial}
  </span>
)

/**
 * Where a move out of a vault lands: Main Account, or `into`, a vault it swaps into. `vaults`
 * are the vaults it can swap into; with any, "Change" calls `onChange`. Given `onPick`, it is the
 * list to pick from instead, Main Account first, and picks `undefined` for it.
 */
export function MoveDestination({
  into,
  vaults,
  onChange,
  onPick,
}: {
  into: HoldingRowView | undefined
  vaults: readonly HoldingRowView[]
  onChange?: () => void
  onPick?: (id: string | undefined) => void
}) {
  if (onPick)
    return (
      <PickerList
        selected={into?.id ?? MAIN}
        onPick={(id) => onPick(id === MAIN ? undefined : id)}
        items={[{ id: MAIN, icon: mainCoin, title: copy.main }, ...vaults.map(vaultPickerItem)]}
      />
    )
  const change = vaults.length > 0 ? onChange : undefined
  if (into) return <VaultCard row={into} onChange={change} />
  return (
    <HoldingSelect icon={mainCoin} title={copy.main} changeLabel={copy.change} onChange={change} />
  )
}
