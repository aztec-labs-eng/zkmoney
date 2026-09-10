import {
  EMPTY_SIGNED_TERMS,
  buildNameClaimTypedData,
  encodeDeploySIPA,
  encodeRegistrationIntentData,
  encodeRegistrationProofs,
  encodeRegistrationRecord,
  encodeSweep,
  predictAccountAddress,
  predictSIPA,
  type UserRecordArg,
} from "@oxide/l1-contracts"
import { keccak256, zeroHash, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import type { OxideTokenSandbox } from "../utils/oxideTokenSandbox.js"
import { mintTestTokens } from "../utils/tee/oxidePortalHarness.js"
import { consentDigest } from "../../../front-core/src/oxide/oxideRegistrationData.js"

export const METADATA_DOMAIN_KEY = `0x${"22".repeat(32)}` as Hex

/** Seed a named account by settling a genuine registration SIPA before migration starts. */
export async function registerMigrationIdentity(
  sandbox: OxideTokenSandbox,
  args: {
    bootstrapKey: Hex
    nameHash: Hex
    record: UserRecordArg
    recipientCommitment: Hex
  },
) {
  const { publicClient, relayerWallet, l1Deployment: d } = sandbox.oxideStack
  const bootstrap = privateKeyToAccount(args.bootstrapKey)
  const owner = await predictAccountAddress(publicClient, d.accountFactory!, bootstrap.address)
  const recordData = encodeRegistrationRecord(owner, args.nameHash, args.record)
  const intentData = encodeRegistrationIntentData({
    owner,
    nameHash: args.nameHash,
    record: args.record,
    fee: 5n * 10n ** 17n,
    beneficiary: privateKeyToAccount(METADATA_DOMAIN_KEY).address,
    recipientCommitment: args.recipientCommitment,
    namePortalRecipient: zeroHash,
  })
  const deployArgs = {
    implementation: d.registrationSIPAImplementation,
    intentHash: keccak256(intentData),
    recoveryAddress: bootstrap.address,
    rollupVersion: BigInt(sandbox.rollupVersion),
    resweepable: false,
  }
  const sipa = await predictSIPA(
    publicClient,
    d.sipaFactory,
    deployArgs.implementation,
    deployArgs.intentHash,
    deployArgs.recoveryAddress,
    deployArgs.rollupVersion,
    false,
  )
  const chainId = BigInt(await publicClient.getChainId())
  const domainAuth = {
    nonce: BigInt(args.nameHash),
    deadline: 9_999_999_999n,
    signature: await privateKeyToAccount(METADATA_DOMAIN_KEY).signTypedData(
      buildNameClaimTypedData({
        chainId,
        nameRegistry: d.nameRegistry,
        nameHash: args.nameHash,
        userAddress: owner,
        nonce: BigInt(args.nameHash),
        deadline: 9_999_999_999n,
      }),
    ),
  }
  const proofs = encodeRegistrationProofs({
    domainAuth,
    signedTerms: EMPTY_SIGNED_TERMS,
    consentSig: await bootstrap.sign({
      hash: consentDigest(recordData, chainId, d.accountMetadataRegistry, sipa),
    }),
  })
  await mintTestTokens(relayerWallet, publicClient, d.testToken, sipa, 2n * 10n ** 18n)
  for (const [to, data] of [
    [d.sipaFactory, encodeDeploySIPA(deployArgs)],
    [
      sipa,
      encodeSweep({
        token: d.testToken,
        relayer: relayerWallet.account!.address,
        intentData,
        proofs,
      }),
    ],
  ] as const) {
    const hash = await relayerWallet.sendTransaction({
      to,
      data,
      account: relayerWallet.account!,
      chain: relayerWallet.chain,
    })
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new Error(`Registration fixture reverted: ${hash}`)
  }
  return { owner, bootstrap }
}
