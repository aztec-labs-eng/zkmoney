import type { Address } from "viem"
import { mintQRHandshakeShare } from "@obsidion/front-core"
import { deriveXmtpSigner } from "@obsidion/sdk"

/** Web deps for one my-code mint. The XMTP handle derives from the in-memory MSK exactly as
 *  mobile's XmtpSigner does (`deriveXmtpSigner(secret.toBigInt())`), so both platforms mint the
 *  same connect-back target for the same account. */
export interface MintMyCodeDeps {
  /** Own tag from wallet identity; absent mints the name-less link. */
  ownTag: string | undefined
  /** In-memory master secret (aztec Fr, structural). */
  masterSecret: { toBigInt(): bigint }
  /** Chain segment of the packet version (config.network). */
  chain: string
  /** Own L2 address for direct display / payment. */
  l2Address?: string
  /** Persist the per-share uuid (IssuedConnectStorage.recordHandshake). */
  record: (uuid: string) => Promise<void>
  uuid?: () => string
  now?: () => number
}

/** Mint one fresh `{tag}.zk.money/connect#<packet>` link. The core encodes before recording, so a
 *  failed encode leaves no local record. */
export function mintMyConnectLink(deps: MintMyCodeDeps): Promise<string> {
  const ownXmtpHandle: Address = deriveXmtpSigner(deps.masterSecret.toBigInt()).address
  return mintQRHandshakeShare({
    name: deps.ownTag || undefined,
    ownXmtpHandle,
    chain: deps.chain,
    l2Address: deps.l2Address,
    uuid: deps.uuid ?? (() => crypto.randomUUID()),
    now: deps.now ?? Date.now,
    record: deps.record,
  })
}
