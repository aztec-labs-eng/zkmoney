import { PageHeader, PrimaryGradientButton, Shimmer, SkeletonBlock } from "@obsidion/web-ds"
import { stageOf } from "@obsidion/wallet-features/card/cardSelectors"
import copy from "@obsidion/wallet-features/card/card.copy"
import { ApplicationPending } from "./ApplicationPending/ApplicationPending"
import { ApplicationDeclined } from "./ApplicationDeclined/ApplicationDeclined"
import { CardScreen } from "./CardScreen/CardScreen"
import { GetCardScreen } from "./GetCardScreen/GetCardScreen"
import { SetupScreen } from "./SetupScreen/SetupScreen"
import { useCard } from "./CardContext"

/** Picks the screen of the card tab from the snapshot: get, pending, declined, set up, or the card. */
export function CardHome() {
  const { snapshot, failed, controller } = useCard()
  if (!snapshot) {
    return (
      <>
        <PageHeader title={copy.title} />
        {failed ? (
          <PrimaryGradientButton title={copy.setup.retry} onClick={() => controller.refresh()} />
        ) : (
          <Shimmer>
            <SkeletonBlock width="100%" height={200} />
          </Shimmer>
        )}
      </>
    )
  }
  switch (stageOf(snapshot)) {
    case "get":
    case "apply":
      return <GetCardScreen />
    case "pending":
      return <ApplicationPending />
    case "declined":
      return <ApplicationDeclined />
    case "setup":
      return <SetupScreen />
    case "card":
      return <CardScreen />
  }
}
