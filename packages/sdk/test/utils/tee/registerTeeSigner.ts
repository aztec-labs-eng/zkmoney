import type { Fr } from "@aztec-labs/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import { createLogger, type Logger } from "@aztec-labs/foundation/log"
import type { Hex } from "viem"

import { TeeRegistryAbi } from "@oxide/l1-contracts/artifacts.js"
import type { TeeRegistryContract } from "@oxide/l1-contracts/tee_registry.js"
import { decodeAttestationTbs } from "@oxide/oxide-lib/attestation/attestation_tbs.js"
import { getCertStagingEntries } from "@oxide/oxide-lib/attestation/cabundle.js"
import type { EnclaveIdentity } from "@oxide/oxide-lib/types.js"

import { Network, type NetworkType } from "../../../src/index.js"
import { waitForSandboxL1ToL2Message } from "../../../src/utils/helper.js"
import type { ObsidionWallet } from "../../../src/obsidion/ObsidionWallet.js"
import { SANDBOX_URL } from "../constants.js"
import type { TestAttestationFixture } from "./gen_test_attestation.js"

const MAX_L1_TX_GAS = 2n ** 24n

export interface RegisterTeeSignerParams {
  signer: EnclaveIdentity
  teeRegistry: TeeRegistryContract
  fixture: TestAttestationFixture
  l1Client: ExtendedViemWalletClient
  network: NetworkType
  logger?: Logger
}

export interface TeeRegistration {
  messageKey: Fr
  leafIndex: bigint
}

export async function registerTeeSigner(params: RegisterTeeSignerParams): Promise<TeeRegistration> {
  const logger = params.logger ?? createLogger("registerTeeSigner")
  const { signer, teeRegistry, fixture } = params

  if (params.network === Network.SANDBOX) {
    const nowTs = Math.ceil(Date.now() / 1000)
    if (Number((await params.l1Client.getBlock()).timestamp) < nowTs) {
      logger.info(`Warping sandbox time to at least ${nowTs}`)
      const res = await fetch(SANDBOX_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "nodeDebug_warpL2TimeAtLeastTo",
          params: [nowTs],
        }),
      })
      const body = (await res.json()) as { error?: { message?: string } }
      if (body.error) throw new Error(`nodeDebug_warpL2TimeAtLeastTo: ${body.error.message}`)
    }
  }

  const { attestationTbs, attestationTbsKeccak, signature } = decodeAttestationTbs(
    fixture.attestationCose,
  )

  logger.info(`Staging the attestation cert chain on TeeRegistry ${teeRegistry.address}`)
  const staged = { waitForReceipt: true, gas: MAX_L1_TX_GAS }
  const { ca, client, leafCertHash } = getCertStagingEntries(fixture.attestationCose)
  for (const { cert, parentCertHash } of ca)
    await teeRegistry.verifyTeeCACert(cert, parentCertHash, staged)
  await teeRegistry.verifyTeeClientCert(client.cert, client.parentCertHash, staged)
  await teeRegistry.verifyTeeAttestationHash(attestationTbs, staged)
  await teeRegistry.verifyTeeAttestationSig(attestationTbsKeccak, signature, leafCertHash, staged)

  logger.info(`Registering TEE ${signer.ethAddress}`)
  const call = {
    address: teeRegistry.address.toString() as Hex,
    abi: TeeRegistryAbi,
    functionName: "registerTee",
    args: [
      `0x${attestationTbs.toString("hex")}`,
      `0x${signature.toString("hex")}`,
      signer.publicKey.x.toString() as Hex,
      signer.publicKey.y.toString() as Hex,
      signer.encryptionPublicKey.x.toString() as Hex,
      signer.encryptionPublicKey.y.toString() as Hex,
    ],
  } as const
  const l1 = params.l1Client
  const gas = (await l1.estimateContractGas({ ...call, account: l1.account })) + 100_000n
  const hash = await l1.writeContract({ ...call, gas })
  const receipt = await l1.waitForTransactionReceipt({ hash })
  if (receipt.status !== "success")
    throw new Error(`registerTee ${hash} reverted (gasUsed ${receipt.gasUsed}/${gas})`)
  const registration = await teeRegistry.getRegistrationMessage(signer.ethAddress)
  logger.info(`TEE registered at leaf ${registration.leafIndex}`)
  return registration
}

export async function awaitTeeRegistrationMessage(args: {
  wallet: ObsidionWallet
  registration: TeeRegistration
  network: NetworkType
  timeoutSeconds?: number
  nodeUrl?: string
}): Promise<void> {
  const { wallet, registration } = args
  const timeoutSeconds = args.timeoutSeconds ?? 300
  if (args.network === Network.SANDBOX) {
    await waitForSandboxL1ToL2Message(wallet.node, registration.messageKey, {
      timeoutSeconds,
      nodeUrl: args.nodeUrl,
    })
    return
  }
  const deadline = Date.now() + timeoutSeconds * 1000
  while (Date.now() < deadline) {
    if (await isL1ToL2MessageReady(wallet.node, registration.messageKey)) return
    await new Promise((r) => setTimeout(r, 10_000))
  }
  throw new Error(
    `TEE registration message ${registration.messageKey} not in the L1->L2 tree after ${timeoutSeconds}s`,
  )
}
