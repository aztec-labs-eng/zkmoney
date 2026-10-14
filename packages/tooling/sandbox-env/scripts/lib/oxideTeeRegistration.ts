import type { Account } from "@aztec-labs/aztec.js/account"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  waitForSandboxL1ToL2Message,
  type EmptyTxFeePaymentMethod,
  type ObsidionWallet,
} from "@obsidion/sdk"
import {
  MockNitroValidatorAbi,
  TeeRegistryAbi,
  type TeeRegistryContract,
} from "@oxide/l1-contracts"
import { fetchUnverifiedAttestation } from "@oxide/oxide-client/enclave_transport.js"
import { getContract } from "viem"
import { publicKeyToAddress } from "viem/accounts"

export interface RegisterLiveEnclaveParams {
  enclaveUrl: string
  teeRegistry: TeeRegistryContract
  l1Client: ExtendedViemWalletClient
  /** Drives the local sequencer until the registration message is in the L1->L2 message tree. */
  wallet: ObsidionWallet
  account: Account
  paymentMethod?: EmptyTxFeePaymentMethod
}

/**
 * Registers a live mock enclave on a TeeRegistry whose validator is a MockNitroValidator. The mock
 * ignores attestation content and returns pointers set through setRegistrationPtrs, so the
 * attestation is a flat PCR0(48) || userData(32) byte concatenation: no signing, CBOR, or cert chain.
 *
 * An enclave already registered on the registry is not registered again; its registration message
 * is still awaited, so a re-run after a crash completes the registration.
 */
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
    // L1 block time, not wall-clock time: the harness can warp Anvil ahead, and the registry checks
    // the attestation's freshness against block.timestamp.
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
  await waitForSandboxL1ToL2Message(params.wallet, params.account, messageKey, {
    timeoutSeconds: 5 * 60,
    feePaymentMethod: params.paymentMethod,
  })
}
