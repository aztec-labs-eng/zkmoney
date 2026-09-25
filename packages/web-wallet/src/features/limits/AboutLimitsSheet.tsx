import { useEffect, useState } from "react"
import type { Address } from "viem"
import { Modal } from "../../ui/Modal"
import { getConfig } from "../../config/env"
import { getOxideTuple } from "../../config/oxideTuple"
import { useSponsoredAllowance } from "../allowance/useSponsoredAllowance"
import { depositValuation } from "../deposit/depositValuation"
import { depositTokensFor } from "../deposit/loadDepositFacts"
import { AboutLimitsContent } from "./AboutLimitsContent"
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
 * and the account's allowance. The shared capacity source is not connected here, so that section
 * shows its explanation only.
 */
export function WalletAboutLimitsSheet({ onClose }: { onClose: () => void }) {
  const config = getConfig()
  const [manifestToken, setManifestToken] = useState<Address>()
  const { snapshot, refresh } = useSponsoredAllowance()

  useEffect(() => {
    let live = true
    getOxideTuple(config).then(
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
      tokens: depositTokensFor(config.network),
      valuationOf: manifestToken
        ? (token) => depositValuation(token, manifestToken, config.l1ChainId)
        : undefined,
    }),
    sponsorship: sponsorshipFacts(snapshot),
  }
  return <AboutLimitsSheet facts={facts} onClose={onClose} onRetrySponsorship={refresh} />
}
