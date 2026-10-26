/**
 * Registration fees pay only a beneficiary of the RegistrationController the NameRegistry names,
 * and only the domainOwner adds one. The deploy adds the pinned oxide tuple's FPC funder when it
 * is missing.
 */
import {
  addBeneficiary,
  readDomainOwner,
  readIsBeneficiary,
  readRegistrationController,
} from "@oxide/l1-contracts"
import { createKmsAccount } from "@obsidion/service-runtime/signers/kmsAccount"
import {
  type Address,
  type Hex,
  type LocalAccount,
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  isAddressEqual,
  zeroAddress,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry, mainnet, sepolia } from "viem/chains"
import { readEnvValue } from "./claimFpcConfig.js"

export type BeneficiaryPlan = "no-funder" | "allowlisted" | "add"

export function beneficiaryPlan(
  fpcFunder: string | undefined,
  allowlisted: boolean,
): BeneficiaryPlan {
  if (!fpcFunder || isAddressEqual(fpcFunder as Address, zeroAddress)) return "no-funder"
  return allowlisted ? "allowlisted" : "add"
}

/** The domainOwner signer: the tier's KMS key, else the sandbox private key, else none. */
export async function resolveDomainOwnerSigner(opts: {
  envFile?: string
}): Promise<LocalAccount | undefined> {
  const keyArn = process.env.CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN
  if (keyArn) {
    const region = process.env.AWS_REGION ?? /^arn:aws:kms:([a-z0-9-]+):/.exec(keyArn)?.[1]
    return createKmsAccount({ keyArn, region })
  }
  const privateKey =
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY ??
    (opts.envFile
      ? readEnvValue(opts.envFile, "OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY")
      : undefined)
  return privateKey ? privateKeyToAccount(privateKey as Hex) : undefined
}

function l1Chain(id: number, rpcUrl: string) {
  return (
    [foundry, sepolia, mainnet].find((chain) => chain.id === id) ??
    defineChain({
      id,
      name: `chain-${id}`,
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [rpcUrl] } },
    })
  )
}

export async function ensureFunderBeneficiary(opts: {
  l1RpcUrl: string
  l1ChainId: number
  nameRegistry: Address
  fpcFunder: string | undefined
  signer: () => Promise<LocalAccount | undefined>
  log?: (line: string) => void
}): Promise<BeneficiaryPlan> {
  const log = opts.log ?? console.log
  if (beneficiaryPlan(opts.fpcFunder, false) === "no-funder") {
    log("oxide manifest names no FPC funder; no registration-fee beneficiary to add")
    return "no-funder"
  }
  const funder = opts.fpcFunder as Address
  const publicClient = createPublicClient({ transport: http(opts.l1RpcUrl) })
  const controller = await readRegistrationController(publicClient, opts.nameRegistry)
  const plan = beneficiaryPlan(funder, await readIsBeneficiary(publicClient, controller, funder))
  if (plan === "allowlisted") {
    log(`FPC funder ${funder} is a registration-fee beneficiary of ${controller}`)
    return plan
  }
  const domainOwner = await readDomainOwner(publicClient, opts.nameRegistry)
  const call = `cast send ${controller} 'addBeneficiary(address)' ${funder} --rpc-url <l1 rpc> <signer of ${domainOwner}>`
  const signer = await opts.signer()
  if (!signer) {
    throw new Error(
      `FPC funder ${funder} is not a registration-fee beneficiary of ${controller} and no ` +
        "domainOwner signer is configured (CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN or " +
        `OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY). ${call}`,
    )
  }
  if (!isAddressEqual(signer.address, domainOwner)) {
    throw new Error(
      `signer ${signer.address} is not NameRegistry.domainOwner ${domainOwner}. ${call}`,
    )
  }
  const walletClient = createWalletClient({
    account: signer,
    chain: l1Chain(opts.l1ChainId, opts.l1RpcUrl),
    transport: http(opts.l1RpcUrl),
  })
  await addBeneficiary(walletClient, publicClient, controller, funder)
  if (!(await readIsBeneficiary(publicClient, controller, funder))) {
    throw new Error(`addBeneficiary(${funder}) on ${controller} did not take effect`)
  }
  log(`added FPC funder ${funder} as a registration-fee beneficiary of ${controller}`)
  return plan
}
