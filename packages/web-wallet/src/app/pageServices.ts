import {
  contractServiceResource,
  createOxideTeeSignerSource,
  type Resource,
  type TeeSignerSource,
} from "@obsidion/front-core"
import type { ContractService, ObsidionWallet } from "@obsidion/sdk"
import { getConfig, getContractServiceOptions } from "../config/env"
import { fleetUrl } from "../config/oxideTuple"
import { connectFleetSigner } from "../features/token/oxideToken"
import { BrowserContractServiceStorage } from "../platform/contracts/BrowserContractServiceStorage"
import type { Page } from "./sessionDeps"

/**
 * The page's Main-token co-signer, following the manifest tuple and sharing every token's fleet
 * signers, and its contract service over the page's wallet. Both outlive every session; the signer
 * is built when first demanded, so a session opens before the config resolves.
 */
export function pageServices(): Pick<Page, "teeSignerSource" | "contractService"> {
  let oxideSource: TeeSignerSource | undefined
  const oxideSigner = (): TeeSignerSource => {
    const config = getConfig()
    return (oxideSource ??= createOxideTeeSignerSource({
      l1RpcUrl: config.l1RpcUrl,
      l1Chain: config.l1Chain,
      transformEnclaveUrl: (url) => fleetUrl(config, { enclaveUrl: url }),
      connect: connectFleetSigner,
    }))
  }
  const contractServices = new WeakMap<Resource<ObsidionWallet>, Resource<ContractService>>()
  return {
    teeSignerSource: {
      get label() {
        return oxideSigner().label
      },
      load: () => oxideSigner().load(),
      subscribe: (onChange) => oxideSigner().subscribe?.(onChange) ?? (() => {}),
      refresh: () => oxideSigner().refresh?.(),
    },
    contractService(wallet) {
      let service = contractServices.get(wallet)
      if (!service) {
        service = contractServiceResource({
          wallet,
          get network() {
            return getConfig().network
          },
          get storage() {
            return new BrowserContractServiceStorage(getConfig().network)
          },
          get options() {
            return getContractServiceOptions()
          },
          // Every sponsored rail here pays through the ClaimFPC, which each registers itself.
          registerSponsorFpc: false,
        })
        contractServices.set(wallet, service)
      }
      return service
    },
  }
}
