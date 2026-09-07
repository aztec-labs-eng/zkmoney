import type { PaylinkParams } from "@obsidion/sdk"
import { keccak256, toBytes } from "viem"

/** Stable recovery key for the escrow's reconstruction inputs. Initialization hashes alone
 * collide for initializerless links. Hash the key material so storage never contains the bearer secret. */
export function paylinkIdentity(
  params: Pick<PaylinkParams, "paylinkType" | "initHash" | "secret" | "taggingPublicKey">,
): string {
  return keccak256(
    toBytes(
      [
        "paylink-withdrawal-v1",
        params.paylinkType,
        params.initHash.toString(),
        params.secret.toString(),
        params.taggingPublicKey.toString(),
      ].join(":"),
    ),
  )
}
