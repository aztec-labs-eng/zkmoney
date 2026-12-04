/**
 * The browser's zkPassport requests, over `@zkpassport/sdk`, loaded on the first request. A request
 * asks for what `ZkPassportCredentials.issue` verifies: a chip-read ID, sanctions, a strict face
 * match and a nationality outside the policy's excluded ones, with a salted identifier under the
 * scope `verified-portal`, bound to the account and the Aztec network, as one compressed proof.
 */
import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type PhoneStage, type PlatformZkPassport } from "@obsidion/front-core"
import type { CredentialProof } from "@obsidion/sdk"
import copy from "@obsidion/wallet-features/verified/verified.copy"
import type { IDCredentialValue } from "@zkpassport/sdk"
import { bytesToHex, hexToBytes, type Hex } from "viem"

const SCOPE = "verified-portal"

/** The Aztec networks zkPassport keeps a registry on. */
const AZTEC_NETWORKS: Partial<Record<Network, "aztec" | "aztec_testnet">> = {
  [Network.MAINNET]: "aztec",
  [Network.TESTNET]: "aztec_testnet",
}

interface KeyPair {
  privateKey: Uint8Array
  publicKey: Uint8Array
}

/** A request's `resume`: its bridge key pair, and the account its proof binds. */
const toResume = (account: string, { privateKey, publicKey }: KeyPair) =>
  JSON.stringify({ account, privateKey: bytesToHex(privateKey), publicKey: bytesToHex(publicKey) })

/** The key pair `resume` holds for `account`; none for another account's or an unreadable one. */
function keyPairOf(resume: string | undefined, account: string): KeyPair | undefined {
  if (!resume) return undefined
  try {
    const held = JSON.parse(resume) as { account: string; privateKey: Hex; publicKey: Hex }
    if (held.account !== account) return undefined
    return { privateKey: hexToBytes(held.privateKey), publicKey: hexToBytes(held.publicKey) }
  } catch {
    return undefined
  }
}

export function browserZkPassport(network: Network): PlatformZkPassport {
  return {
    async open({ account, excluded, resume }, signal) {
      const chain = AZTEC_NETWORKS[network]
      if (!chain)
        throw new WalletError("verified.scanFailed", `no zkPassport registry on ${network}`)
      const { ZKPassport, NullifierType, VerificationMethod } = await import("@zkpassport/sdk")
      const zk = new ZKPassport()
      const resumed = keyPairOf(resume, account)
      const builder = await zk
        .request({
          ...copy.request,
          scope: SCOPE,
          mode: "compressed",
          uniqueIdentifierType: NullifierType.SALTED,
          allowedVerificationMethods: [VerificationMethod.ICAO_CHIP],
          ...(resumed && { keyPairOverride: resumed, replayMissedMessages: true }),
        })
        .catch((err: unknown) => {
          throw new WalletError("verified.scanFailed", "request", { cause: err })
        })
      const request = builder
        .sanctions()
        .facematch("strict")
        .out("nationality", excluded as IDCredentialValue<"nationality">[])
        .bind("user_address", account as Hex)
        .bind("chain", chain)
        .done()
      const keyPair = zk.getRequestKeyPair(request.requestId)
      if (!keyPair) throw new WalletError("invariant", "an open request has no key pair")
      const phone = memoryStore<PhoneStage | undefined>(undefined)
      request.onRequestReceived(() => phone.set("received"))
      request.onGeneratingProof(() => phone.set("proving"))
      const proof = new Promise<CredentialProof>((resolve, reject) => {
        request.onProofGenerated((result) => {
          phone.set("proved")
          zk.getAztecVerifierParameters({ proof: result, network: chain }).then(resolve, (err) =>
            reject(new WalletError("verified.scanFailed", "verifier parameters", { cause: err })),
          )
        })
        request.onReject(() => reject(new WalletError("verified.scanDeclined")))
        request.onError((error) => reject(new WalletError("verified.scanFailed", error)))
        // The bridge keeps the request: `resume` opens it again.
        const stop = () => {
          zk.cancelRequest(request.requestId)
          reject(signal.reason)
        }
        if (signal.aborted) stop()
        else signal.addEventListener("abort", stop, { once: true })
      })
      return { url: request.url, resume: toResume(account, keyPair), phone: phone.readonly, proof }
    },
  }
}
