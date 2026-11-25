/**
 * `/d/new`: an Ethereum address, a title and optional terms, saved and published as a short
 * donation link, above the account's links and how each one's publishing stands.
 */
import { useState } from "react"
import { useStore } from "@obsidion/front-core/react"
import { PrimaryGradientButton, ScreenNavBar, TextField } from "@obsidion/web-ds"
import { selectDonationDraft } from "@obsidion/wallet-features/flows/donate/donationDraft"
import {
  newDonationDeps,
  openNewDonationFlow,
  selectDonationLinks,
} from "@obsidion/wallet-features/flows/donate/donationLinkCreation"
import { donationCardOrigin } from "../../../config/features"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { DonationLinkRow } from "../DonationLinkRow/DonationLinkRow"
import copy from "./NewDonationScreen.copy"
import styles from "./NewDonationScreen.module.css"

export function NewDonationScreen() {
  const session = useSession()
  const [address, setAddress] = useState("")
  const [title, setTitle] = useState("")
  const [terms, setTerms] = useState("")
  const flow = useScreenFlow({}, () => openNewDonationFlow(newDonationDeps(session)))
  const { shown, saving, publishing } = useStore(flow.state)
  const links = useStore(flow.links, (set) => set.records)
  const operations = useStore(session.operations.view, (set) => set.records)
  const rows = selectDonationLinks(links, operations, publishing, donationCardOrigin)
  const draft = { address, title, terms }
  const { wrong } = selectDonationDraft(draft)
  const create = () =>
    void flow.create(draft).then((saved) => {
      if (!saved) return
      setAddress("")
      setTitle("")
      setTerms("")
    })

  return (
    <div className="ww-flow" data-testid="new-donation">
      <ScreenNavBar title={copy.title} />
      <div className={styles.form}>
        <p className={styles.intro}>{copy.intro}</p>
        <TextField
          label={copy.address}
          value={address}
          onChange={setAddress}
          placeholder={copy.addressPlaceholder}
          disabled={saving}
          error={shown && wrong.address ? copy.addressError : undefined}
        />
        <TextField
          label={copy.name}
          value={title}
          onChange={setTitle}
          placeholder={copy.namePlaceholder}
          disabled={saving}
          error={shown && wrong.title ? copy.nameError : undefined}
        />
        <TextField
          label={copy.terms}
          value={terms}
          onChange={setTerms}
          placeholder={copy.termsPlaceholder}
          inputMode="url"
          disabled={saving}
          error={shown && wrong.terms ? copy.termsError : undefined}
        />
        {!(shown && wrong.terms) && <p className={styles.helper}>{copy.termsHelper}</p>}
        <PrimaryGradientButton
          title={copy.create}
          isLoading={saving}
          isDisabled={saving}
          onClick={create}
        />
      </div>
      {rows.length > 0 && (
        <section className={styles.links} data-testid="donation-links">
          <h2 className={styles.heading}>{copy.links}</h2>
          {rows.map((row) => (
            <DonationLinkRow key={row.seed} row={row} onPublish={() => flow.publish(row.seed)} />
          ))}
        </section>
      )}
    </div>
  )
}
