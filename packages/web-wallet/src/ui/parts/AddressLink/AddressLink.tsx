import { shortL1Addr } from "../format"
import styles from "./AddressLink.module.css"

/**
 * An address in a line of text, cut like MetaMask cuts it or named by `label`, linked to its page
 * on the explorer of the chain it is on. Its title holds the whole address.
 */
export function AddressLink({
  address,
  url,
  label = shortL1Addr(address),
}: {
  address: string
  /** The explorer page; the address shows unlinked where its chain has no public explorer. */
  url?: string
  label?: string
}) {
  return url ? (
    <a className={styles.link} href={url} target="_blank" rel="noreferrer" title={address}>
      {label}
    </a>
  ) : (
    <span title={address}>{label}</span>
  )
}
