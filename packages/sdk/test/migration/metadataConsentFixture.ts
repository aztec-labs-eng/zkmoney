import { createHash } from "node:crypto"
import { p256 } from "@noble/curves/p256"
import { encodeAddAuthKey } from "@oxide/l1-contracts"
import { toHex, type Address } from "viem"
import {
  signMetadataConsent,
  type MetadataConsentSigner,
} from "../../../front-core/src/oxide/metadataConsent.js"
import type { OxideTokenSandbox } from "../utils/oxideTokenSandbox.js"

/** Installs a fixture key; migration consent still passes the real account's ERC-1271 check. */
export async function makeSettlementConsent(
  sandbox: OxideTokenSandbox,
  owner: Address,
  bootstrap: MetadataConsentSigner["bootstrap"],
  authority: "bootstrap" | "passkey",
) {
  const { publicClient: client, relayerWallet: wallet } = sandbox.oxideStack
  const scalar = 987654321n
  const point = p256.ProjectivePoint.BASE.multiply(scalar).toAffine()
  const publicKey = { qx: toHex(point.x, { size: 32 }), qy: toHex(point.y, { size: 32 }) }
  if (authority === "passkey") {
    await client.request({ method: "anvil_impersonateAccount" as never, params: [owner] as never })
    try {
      await client.request({
        method: "anvil_setBalance" as never,
        params: [owner, "0x1000000000000000000"] as never,
      })
      const hash = await wallet.sendTransaction({
        account: owner,
        chain: wallet.chain,
        to: owner,
        data: encodeAddAuthKey(publicKey, "0x"),
      })
      if ((await client.waitForTransactionReceipt({ hash })).status !== "success")
        throw new Error("Fixture passkey installation failed")
    } finally {
      await client.request({
        method: "anvil_stopImpersonatingAccount" as never,
        params: [owner] as never,
      })
    }
  }
  const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest()
  return (digest: `0x${string}`) =>
    signMetadataConsent(
      {
        client,
        owner,
        bootstrap,
        ...(authority === "passkey"
          ? {
              passkey: {
                publicKey,
                signChallenge: async (challenge: `0x${string}`) => {
                  const clientDataJSON = JSON.stringify({
                    type: "webauthn.get",
                    challenge: Buffer.from(challenge.slice(2), "hex").toString("base64url"),
                    origin: "https://wallet.example",
                  })
                  const authenticatorData = Buffer.concat([
                    sha(Buffer.from("wallet.example")),
                    Buffer.from([5, 0, 0, 0, 1]),
                  ])
                  const signature = p256
                    .sign(
                      sha(Buffer.concat([authenticatorData, sha(Buffer.from(clientDataJSON))])),
                      scalar,
                    )
                    .toCompactHex()
                  return {
                    signature: `0x${signature}` as const,
                    webauthn: {
                      authenticatorData: toHex(authenticatorData),
                      clientDataJSON,
                      challengeIndex: clientDataJSON.indexOf('"challenge"'),
                      typeIndex: clientDataJSON.indexOf('"type"'),
                    },
                  }
                },
              },
            }
          : {}),
      },
      digest,
    )
}
