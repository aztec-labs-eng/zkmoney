/** `/d/new`: an Ethereum address, a title and optional terms, published as a short donation link. */
import { useState } from "react"
import { getAddress, isAddress, zeroAddress } from "viem"
import { donationTermsUrl, donationTitle } from "@obsidion/sdk"
import { CopyableLinkRow, PrimaryGradientButton, ScreenNavBar, TextField } from "@obsidion/web-ds"
import { showReportableError } from "../../../errors/errorModal"
import { useLinkSharing } from "../../../ui/hooks"
import { useSession } from "../../../session/session"
import { publishDonationLink } from "../donationLinkCreation"
import copy from "./NewDonationScreen.copy"
import styles from "./NewDonationScreen.module.css"

export function NewDonationScreen() {
  const session = useSession()
  const [address, setAddress] = useState("")
  const [title, setTitle] = useState("")
  const [terms, setTerms] = useState("")
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [url, setUrl] = useState<string>()
  const { copied, copy: copyUrl } = useLinkSharing(url, title)

  const recipient =
    isAddress(address.trim()) && getAddress(address.trim()) !== zeroAddress
      ? getAddress(address.trim())
      : undefined
  const name = donationTitle(title.trim())
  const termsUrl = terms.trim() ? donationTermsUrl(terms.trim()) : undefined
  const termsBad = !!terms.trim() && !termsUrl

  const create = async () => {
    setShown(true)
    if (!recipient || name === undefined || termsBad || busy) return
    setBusy(true)
    try {
      setUrl(
        await publishDonationLink(session, {
          recipient,
          title: name,
          ...(termsUrl ? { terms: termsUrl } : {}),
        }),
      )
    } catch (e) {
      showReportableError(e, "donation-link:create")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ww-flow" data-testid="new-donation">
      <ScreenNavBar title={copy.title} />
      {url ? (
        <div className={styles.form}>
          <p className={styles.intro}>{copy.ready}</p>
          <CopyableLinkRow url={url} copied={copied} onCopy={() => void copyUrl()} />
          <PrimaryGradientButton
            title={copied ? copy.copied : copy.copy}
            onClick={() => void copyUrl()}
          />
          <PrimaryGradientButton
            title={copy.another}
            buttonStyle="secondary"
            onClick={() => {
              setUrl(undefined)
              setShown(false)
            }}
          />
        </div>
      ) : (
        <div className={styles.form}>
          <p className={styles.intro}>{copy.intro}</p>
          <TextField
            label={copy.address}
            value={address}
            onChange={setAddress}
            placeholder={copy.addressPlaceholder}
            disabled={busy}
            error={shown && !recipient ? copy.addressError : undefined}
          />
          <TextField
            label={copy.name}
            value={title}
            onChange={setTitle}
            placeholder={copy.namePlaceholder}
            disabled={busy}
            error={shown && name === undefined ? copy.nameError : undefined}
          />
          <TextField
            label={copy.terms}
            value={terms}
            onChange={setTerms}
            placeholder={copy.termsPlaceholder}
            inputMode="url"
            disabled={busy}
            error={shown && termsBad ? copy.termsError : undefined}
          />
          {!(shown && termsBad) && <p className={styles.helper}>{copy.termsHelper}</p>}
          <PrimaryGradientButton
            title={busy ? copy.publishing : copy.create}
            isLoading={busy}
            isDisabled={busy}
            onClick={() => void create()}
          />
        </div>
      )}
    </div>
  )
}
