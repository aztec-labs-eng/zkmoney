import {
  mintableOrigin,
  mintRequestLink,
  sipaDeploymentTag,
  sipaLinkPreimage,
  type MintedRequestLink,
  type MintRequestLinkArgs,
  type StoredRequest,
  type SipaOrigin,
} from "@obsidion/front-core/headless"
import type { Network } from "@obsidion/sdk"

export function requestLinkOrigin(origin: string, network: Network): string {
  return mintableOrigin(origin, network)
}

export function payPageUrl(origin: string, tag: string): string {
  return `${origin.replace(/\/$/, "")}/pay/${encodeURIComponent(tag)}`
}

export interface RequestLinkStore {
  add(row: StoredRequest): Promise<void>
}

export async function createAndStoreRequestLink(
  input: MintRequestLinkArgs,
  store: RequestLinkStore,
  originOf: (sipa: string) => Promise<SipaOrigin | undefined>,
): Promise<MintedRequestLink> {
  const origin = input.sipaAddress ? await originOf(input.sipaAddress) : undefined
  const minted = mintRequestLink({
    ...input,
    sipaPreimage: input.sipaPreimage ?? (origin && sipaLinkPreimage(origin)),
    sipaDeployment: input.sipaDeployment ?? (origin && sipaDeploymentTag(origin)),
  })
  await store.add(minted.row)
  return minted
}
