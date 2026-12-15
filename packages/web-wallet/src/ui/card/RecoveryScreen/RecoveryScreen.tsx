import { useNavigate } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import { InfoBox, ListRow, PageHeader, PrimaryGradientButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { formatCents } from "@obsidion/wallet-features/card/cardFormat"
import { errorWords } from "@obsidion/wallet-features/card/cardSelectors"
import { fmt } from "../../../lib/fmt"
import { CARD_PATH } from "../../shell/navPaths"
import { useCard } from "../CardContext"

/** 18 decimals: 10^16 base units are one cent. */
const centsOf = (units: bigint) => units / 10n ** 16n

/** Finds the user's Vaults from the account secret alone. No Card System call. */
export function RecoveryScreen() {
  const { controller } = useCard()
  const navigate = useNavigate()
  const state = useStore(controller.action)
  const found = useStore(controller.found)
  const scanning = state.status === "working" && state.name === "recover"
  return (
    <>
      <PageHeader
        title={copy.recovery.title}
        back={{ label: copy.common.back, onClick: () => navigate(CARD_PATH) }}
      />
      <p>{copy.recovery.lead}</p>
      <PrimaryGradientButton
        title={scanning ? copy.recovery.scanning : copy.recovery.scan}
        isLoading={scanning}
        onClick={() => void controller.recover()}
      />
      {state.status === "failed" && state.name === "recover" && (
        <InfoBox tone="alert">{errorWords(state.error)}</InfoBox>
      )}
      {found?.length === 0 && <InfoBox>{copy.recovery.none}</InfoBox>}
      {found?.map(({ handle, balance }) => (
        <ListRow
          key={handle.address.toString()}
          title={handle.address.toString()}
          subtitle={
            balance > 0n
              ? fmt(copy.recovery.found, { amount: formatCents(centsOf(balance)) })
              : copy.recovery.foundEmpty
          }
        />
      ))}
    </>
  )
}
