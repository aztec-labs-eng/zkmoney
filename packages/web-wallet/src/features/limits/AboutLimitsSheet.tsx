import { useEffect, useState } from "react"
import type { Address } from "viem"
import { Modal } from "../../ui/Modal"
import { getConfig } from "../../config/env"
import { getOxideTuple } from "../../config/oxideTuple"
import { useSponsoredAllowance } from "../allowance/useSponsoredAllowance"
import { depositValuation } from "../deposit/depositValuation"
import { depositTokensFor } from "../deposit/loadDepositFacts"
import type { SipaCapacityKey } from "@obsidion/front-core"
import { sipaProcessingObserver } from "../deposit/sipaProcessing"
import { AboutLimitsContent } from "./AboutLimitsContent"
import { sourceFromSipaKey } from "./capacitySources"
import { useAboutLimitsCapacity, type CapacitySource } from "./useAboutLimitsCapacity"
import { productLimitFacts, sponsorshipFacts } from "./aboutLimitsFacts"
import type { AboutLimitsFacts, AboutLimitsFormat } from "./aboutLimitsView"

/** The About limits sheet, drawn from the facts it is given. */
export function AboutLimitsSheet({
  facts,
  onClose,
  onRetryCapacity,
  onRetrySponsorship,
  format,
}: {
  facts: AboutLimitsFacts
  onClose: () => void
  onRetryCapacity?: () => void
  onRetrySponsorship?: () => void
  format?: AboutLimitsFormat
}) {
  return (
    <Modal title="About limits" onClose={onClose}>
      <div data-testid="about-limits-sheet">
        <AboutLimitsContent
          facts={facts}
          onRetryCapacity={onRetryCapacity}
          onRetrySponsorship={onRetrySponsorship}
          format={format}
        />
      </div>
    </Modal>
  )
}

/**
 * The sheet for the signed-in wallet: the product policy, the token valuation matched by address,
 * the capacity bucket `capacity` names, and the account's allowance.
 */
export function WalletAboutLimitsSheet({
  onClose,
  capacity = { kind: "active" },
  settlementSymbol,
}: {
  onClose: () => void
  capacity?: CapacitySource
  /** The token the bucket is metered in; defaults to the deployment's settlement token. */
  settlementSymbol?: string
}) {
  const config = getConfig()
  const tokens = depositTokensFor(config.network)
  const [manifestToken, setManifestToken] = useState<Address>()
  const { snapshot, refresh } = useSponsoredAllowance()
  const shared = useAboutLimitsCapacity(capacity, settlementSymbol ?? tokens[0].symbol)

  useEffect(() => {
    let live = true
    // A profile that cannot name its manifest throws here; the sheet then shows no valuation.
    Promise.resolve()
      .then(() => getOxideTuple(config))
      .then(
        (tuple) => {
          if (live && tuple.token) setManifestToken(tuple.token as Address)
        },
        (error: unknown) => console.warn("[limits] deposit token read failed:", error),
      )
    // Uses change with every sponsored batch, so opening the sheet reads again.
    refresh()
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once per opening
  }, [])

  const facts: AboutLimitsFacts = {
    product: productLimitFacts({
      tokens,
      valuationOf: manifestToken
        ? (token) => depositValuation(token, manifestToken, config.l1ChainId)
        : undefined,
    }),
    capacity: shared.facts,
    sponsorship: sponsorshipFacts(snapshot),
  }
  return (
    <AboutLimitsSheet
      facts={facts}
      onClose={onClose}
      onRetryCapacity={shared.retry}
      onRetrySponsorship={refresh}
    />
  )
}

/** The link beside a recorded deposit's processing reason, on that deposit's own bucket. */
export function PendingLimitsLink({
  sipaAddress,
  capacityKey,
  settlementSymbol,
}: {
  sipaAddress: string
  capacityKey: SipaCapacityKey | undefined
  settlementSymbol?: string
}) {
  const capacity = sourceFromSipaKey(
    capacityKey,
    () => void sipaProcessingObserver()?.retry(sipaAddress),
  )
  return <AboutLimitsLink capacity={capacity} settlementSymbol={settlementSymbol} />
}

/** "About limits" beside a limit or reason; opens the sheet for this context's capacity bucket. */
export function AboutLimitsLink({
  capacity,
  settlementSymbol,
}: {
  capacity: CapacitySource
  settlementSymbol?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="zkm-btn-reset ww-about-limits__link"
        data-testid="about-limits-link"
        onClick={() => setOpen(true)}
      >
        About limits
      </button>
      {open && (
        <WalletAboutLimitsSheet
          capacity={capacity}
          settlementSymbol={settlementSymbol}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}
