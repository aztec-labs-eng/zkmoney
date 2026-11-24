/** `/d/new`: an Ethereum address, a title and optional terms, published as a short donation link. */
import { useState } from "react"
import { useStore } from "@obsidion/front-core/react"
import { CopyableLinkRow, PrimaryGradientButton, ScreenNavBar, TextField } from "@obsidion/web-ds"
import { selectDonationDraft } from "@obsidion/wallet-features/flows/donate/donationDraft"
import { openNewDonationFlow } from "@obsidion/wallet-features/flows/donate/donationLinkCreation"
import { donationCardOrigin } from "../../../config/features"
import { useSession } from "../../../session/session"
import { useLinkSharing } from "../../../ui/hooks"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import copy from "./NewDonationScreen.copy"
import styles from "./NewDonationScreen.module.css"

export function NewDonationScreen() {
  const session = useSession()
  const [address, setAddress] = useState("")
  const [title, setTitle] = useState("")
  const [terms, setTerms] = useState("")
  const flow = useScreenFlow({}, () =>
    openNewDonationFlow({ session, cardOrigin: donationCardOrigin }),
  )
  const { shown, published } = useStore(flow.state)
  const operation = useStore(session.operations.view, ({ records }) =>
    records.find((r) => r.operationId === published?.operationId),
  )
  const url = published && operation?.state === "settled" ? published.url : undefined
  const busy = !!published && !url && operation?.state !== "failed"
  const { copied, copy: copyUrl } = useLinkSharing(url, title)
  const draft = { address, title, terms }
  const { wrong } = selectDonationDraft(draft)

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
            onClick={flow.another}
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
            error={shown && wrong.address ? copy.addressError : undefined}
          />
          <TextField
            label={copy.name}
            value={title}
            onChange={setTitle}
            placeholder={copy.namePlaceholder}
            disabled={busy}
            error={shown && wrong.title ? copy.nameError : undefined}
          />
          <TextField
            label={copy.terms}
            value={terms}
            onChange={setTerms}
            placeholder={copy.termsPlaceholder}
            inputMode="url"
            disabled={busy}
            error={shown && wrong.terms ? copy.termsError : undefined}
          />
          {!(shown && wrong.terms) && <p className={styles.helper}>{copy.termsHelper}</p>}
          <PrimaryGradientButton
            title={busy ? copy.publishing : copy.create}
            isLoading={busy}
            isDisabled={busy}
            onClick={() => flow.create(draft)}
          />
        </div>
      )}
    </div>
  )
}
