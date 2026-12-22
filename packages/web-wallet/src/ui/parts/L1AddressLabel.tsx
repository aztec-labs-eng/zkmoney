import { useEnsName } from "@obsidion/front-core/react"
// eslint-disable-next-line local/ui-session -- ZKM-1668
import { useSession } from "../../session/session"
import { fmt } from "../../lib/fmt"
import { shortL1Addr } from "./format"
import copy from "./L1AddressLabel.copy"
import { Blockie } from "./L1AddressText"

export function L1AddressLabel({
  address,
  name,
  href,
}: {
  address: string
  name?: string
  href?: string
}) {
  const ens = useEnsName(address, useSession().page.chain.ensName)
  const label = (
    <>
      <Blockie address={address} />
      {ens ? (
        <span className="ww-ens-name" title={fmt(copy.ensTitle, { ens, address })}>
          {ens}
        </span>
      ) : (
        shortL1Addr(address)
      )}
    </>
  )
  if (!name && !href) return label
  return (
    <span className="ww-party">
      {name && (
        <span className="ww-party__name" title={name}>
          {name}
        </span>
      )}
      {href ? (
        <a className="ww-party__addr" href={href} target="_blank" rel="noreferrer">
          {label}
        </a>
      ) : (
        <span className="ww-party__addr">{label}</span>
      )}
    </span>
  )
}
