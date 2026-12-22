import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { waitForSandboxL1ToL2Message } from "@obsidion/sdk"
import { MockNitroValidatorAbi, TeeRegistryAbi } from "@oxide/l1-contracts/artifacts.js"
import type { TeeRegistryContract } from "@oxide/l1-contracts/tee_registry.js"
import { fetchUnverifiedAttestation } from "@oxide/oxide-client/enclave_transport.js"
import { getContract } from "viem"
import { publicKeyToAddress } from "viem/accounts"

export interface RegisterLiveEnclaveParams {
  enclaveUrl: string
  teeRegistry: TeeRegistryContract
  l1Client: ExtendedViemWalletClient
  node: AztecNode
}

export async function registerLiveEnclave(params: RegisterLiveEnclaveParams): Promise<void> {
  const { teeRegistry, l1Client } = params
  const { attestation, userData } = await fetchUnverifiedAttestation(params.enclaveUrl)
  const coordinates = [userData.publicKeyX, userData.publicKeyY].map((c) =>
    c.toBuffer().toString("hex"),
  )
  const tee = EthAddress.fromString(publicKeyToAddress(`0x04${coordinates.join("")}`))

  if (await teeRegistry.isTeeRegistered(tee)) {
    console.log(
      `Enclave ${tee.toString()} is already registered on TeeRegistry ${teeRegistry.address}.`,
    )
  } else {
    const latestBlock = await l1Client.getBlock()
    const nitroValidator = await l1Client.readContract({
      address: teeRegistry.address.toString(),
      abi: TeeRegistryAbi,
      functionName: "TEE_NITRO_VALIDATOR",
    })
    const validator = getContract({
      address: nitroValidator,
      abi: MockNitroValidatorAbi,
      client: l1Client,
    })
    await l1Client.waitForTransactionReceipt({
      hash: await validator.write.setRegistrationPtrs([latestBlock.timestamp * 1000n, 0n, 48n]),
    })
    await teeRegistry.registerTee(
      attestation,
      Buffer.alloc(0),
      userData.publicKeyX,
      userData.publicKeyY,
      userData.encPubKeyX,
      userData.encPubKeyY,
      { waitForReceipt: true },
    )
  }

  const { messageKey } = await teeRegistry.getRegistrationMessage(tee)
  await waitForSandboxL1ToL2Message(params.node, messageKey, { timeoutSeconds: 5 * 60 })
}
