import { useNavigate } from "react-router-dom"
import { PageHeader, PrimaryGradientButton } from "@obsidion/web-ds"
import card from "@obsidion/wallet-features/card/card.copy"
import { WALLET_PATH } from "../../shell/navPaths"

/** The provider did not approve the application. The words are neutral. */
export function ApplicationDeclined() {
  const navigate = useNavigate()
  return (
    <>
      <PageHeader title={card.declined.title} />
      <p>{card.declined.lead}</p>
      <PrimaryGradientButton
        title={card.declined.back}
        buttonStyle="secondary"
        onClick={() => navigate(WALLET_PATH)}
      />
    </>
  )
}
