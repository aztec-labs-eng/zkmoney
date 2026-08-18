/**
 * The contract class the live staging deployment runs for one oxide manifest field.
 *
 * The instance address comes from the manifest rather than a pin: oxide moves every instance on
 * each deploy while the class only moves when their contract source does, so resolving the address
 * leaves the sentinels asserting the one thing that must not drift. A redeploy of unchanged source
 * needs no edit here.
 */
import {
  AZTEC_API_KEY_HEADER,
  AZTEC_NODE_API_KEY,
  OXIDE_ENV_PROFILES,
} from "@obsidion/core/constants"
import { Network } from "@obsidion/core/types"

// The manifest carries no Aztec node, so the band's node stays a constant.
const TESTNET_NODE_URL = "https://v5.testnet.rpc.aztec-labs.com"

type OxideField = "l2Token" | "l2SipaBroadcaster"

export async function liveInstanceClassId(
  field: OxideField,
): Promise<{ address: string; classId: string }> {
  const profile = OXIDE_ENV_PROFILES[Network.TESTNET]
  if (!profile) throw new Error("no baked testnet oxide profile to resolve the live instance from")

  const manifest = (await (await fetch(profile.manifestUrl)).json()) as {
    versions?: Record<string, { current?: Partial<Record<OxideField, string>> }>
  }
  const address = manifest.versions?.[profile.version]?.current?.[field]
  if (!address) {
    throw new Error(
      `manifest ${profile.manifestUrl} has no versions.${profile.version}.current.${field}`,
    )
  }

  const response = await fetch(TESTNET_NODE_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(AZTEC_NODE_API_KEY ? { [AZTEC_API_KEY_HEADER]: AZTEC_NODE_API_KEY } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "node_getContract",
      params: [address],
      id: 1,
    }),
  })
  const body = (await response.json()) as {
    result?: { currentContractClassId?: string }
    error?: { message?: string }
  }
  if (!body.result?.currentContractClassId) {
    throw new Error(
      `node_getContract(${address}) returned no class id: ${JSON.stringify(body.error ?? body)}`,
    )
  }
  return { address, classId: body.result.currentContractClassId }
}
