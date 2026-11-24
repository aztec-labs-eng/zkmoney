/** `/d/<code>/give`: an unlocked account's donate page, behind the wallet's gates. */
import { useParams, useSearchParams } from "react-router-dom"
import { wholeDollars } from "@obsidion/wallet-features/donate/donationAmounts"
import { DonateScreen } from "../DonateScreen/DonateScreen"
import { DonationLookup } from "../DonationLookup/DonationLookup"

export function DonateGive() {
  const { code = "" } = useParams()
  const [search] = useSearchParams()
  return (
    <DonationLookup code={code}>
      {({ link, seed, decimals }) => (
        <DonateScreen
          link={link}
          seed={seed}
          decimals={decimals}
          amount={wholeDollars(search.get("amount"))}
        />
      )}
    </DonationLookup>
  )
}
