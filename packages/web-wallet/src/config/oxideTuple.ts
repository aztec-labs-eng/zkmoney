import type { OxideEnvTuple } from "@obsidion/core/types"
export {
  l1MulticallClient,
  l1PublicClient,
  requireTupleField,
  rollupScanFloor,
} from "@obsidion/front-core"
import type { WebWalletConfig } from "./env"

/** The fleet a deployment's requests go to: the configured enclave override, else the manifest's router URL. */
export function fleetUrl(
  config: WebWalletConfig,
  tuple: Pick<OxideEnvTuple, "enclaveUrl">,
): string {
  return config.enclaveUrl ? `${config.enclaveUrl}/rpc` : tuple.enclaveUrl
}
