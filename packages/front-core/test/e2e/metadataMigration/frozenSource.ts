import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { SignatureBudget } from "@oxide/tee-enclave/signature_budget.js"
import { PortalLink } from "@oxide/oxide-lib/types.js"
import type { Hex } from "viem"
import { foundry } from "viem/chains"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { ContractName, OxideEnvTuple } from "@obsidion/core/types"
import { nodeDebug, waitForProvenBlock } from "@obsidion/e2e-harness/proven"
import type { ObsidionAccount } from "../../../../sdk/src/obsidion/alpha/account/ObsidionAccount.js"
import { ObsidionWalletTest } from "../../../../sdk/src/obsidion/ObsidionWalletTest.js"
import { makeRollupNonCanonical } from "../../../../sdk/src/sandbox/rollup.js"
import { alphaPasskeySet } from "../../../../sdk/src/obsidion/alpha/account/alphaPasskeySet.js"
import {
  readRefundableFrozenDeposits,
  readRefundableFrozenNotes,
} from "../../../../sdk/src/services/migration/FrozenRefundMigrationRuntime.js"
import { readSipaDepositsConsumed } from "../../../../sdk/src/services/sipa/sipaClaim.js"
import { TokenService } from "../../../../sdk/src/services/token/TokenService.js"
import { waitForSandboxL1ToL2Message } from "../../../../sdk/src/utils/helper.js"
import {
  l1DepositAndClaimPrivateBalance,
  l1PortalDeposit,
  linkSandboxTeeSigner,
  publishThrough,
  tryDeploySandboxTeePortalStack,
  type OxideTokenSandbox,
} from "../../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import { SoftwareWebauthnKey } from "../../../../sdk/test/utils/wallet/softwareWebauthn.js"

export type SourceChain = Pick<
  OxideTokenSandbox,
  "wallet" | "node" | "accounts" | "sponsoredFeePaymentMethod" | "rollupVersion"
> & {
  nodeUrl: string
}

class PasskeyAccountWallet extends ObsidionWalletTest {
  protected override getAccountContractName(): ContractName {
    return DEFAULT_CONTRACTS.obsidionAccountAlpha
  }
}

export async function createPasskeyUsers(
  chains: Array<Pick<SourceChain, "wallet" | "node">>,
  {
    secret,
    passkey,
    other = new SoftwareWebauthnKey(),
  }: { secret: Fr; passkey: SoftwareWebauthnKey; other?: SoftwareWebauthnKey } = {
    secret: Fr.random(),
    passkey: new SoftwareWebauthnKey(),
  },
): Promise<ObsidionAccount[]> {
  const set = [passkey.pubkeyHex, other.pubkeyHex]
  const signer = (await alphaPasskeySet(set)).keys[1] === passkey.pubkeyHex ? passkey : other
  return Promise.all(
    chains.map(async ({ wallet, node }) => {
      const user = await new PasskeyAccountWallet(wallet.pxe, node, wallet.networkId, {
        contractService: () => wallet.contractService,
      }).createObsidionAccount(secret, signer.provider(set))
      await wallet.setAccounts([user], "alpha")
      return user
    }),
  )
}

export const FROZEN_NOTES = [30n * 10n ** 18n, 20n * 10n ** 18n] as const

export const SPENT_AFTER_FREEZE = 10n * 10n ** 18n

export const SECOND_DEPOSIT = 20n * 10n ** 18n

export const UNPROCESSED_DEPOSIT = 5n * 10n ** 18n

const FINALITY_BLOCKS = 64

export type FrozenFunds = "notes" | "deposits"

const L1_URL = process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545"

async function deploySourcePortal(
  sandbox: OxideTokenSandbox,
  user: ObsidionAccount,
  chain: SourceChain,
) {
  const { wallet, node, accounts, rollupVersion } = chain
  const unlinked = new LocalTeeSigner(
    Buffer32.random(),
    PortalLink.from({
      l1Portal: EthAddress.ZERO,
      l2Token: AztecAddress.ZERO,
      teeRegistry: EthAddress.ZERO,
    }),
    SignatureBudget.create(),
  )
  const tokenService = await TokenService.create(wallet, user)
  const publisher = publishThrough(tokenService, accounts[0]!)
  const stack = await tryDeploySandboxTeePortalStack(node, unlinked, {
    publishL2Token: publisher.publishL2Token,
    existingTestToken: sandbox.oxideStack.l1Deployment.testToken,
    relayerPrivateKey: sandbox.oxideStack.relayerPrivateKey,
  })
  if (!stack) throw new Error("The source portal stack needs the sandbox's L1")
  const token = publisher.published()
  await waitForSandboxL1ToL2Message(node, stack.teeRegistration.messageKey, {
    nodeUrl: chain.nodeUrl,
  })
  const { teeSigner } = linkSandboxTeeSigner(unlinked, stack)
  tokenService.setTeeSigner(teeSigner)
  const total = 50n * 10n ** 18n
  const deposit = await l1DepositAndClaimPrivateBalance({
    oxideStack: stack,
    wallet,
    recipient: user.getAddress(),
    amount: total,
    sharedSecretFr: Fr.random(),
    tokenContract: token,
    nodeUrl: chain.nodeUrl,
  })
  await sandbox.contractService.setContractAddress(
    DEFAULT_CONTRACTS.oxideToken,
    sandbox.tokenContract.address,
  )
  const d = stack.l1Deployment
  const tuple = {
    portal: d.tokenPortal,
    token: d.testToken,
    l2Token: token.address.toString(),
    plainWithdrawalExecutor: d.plainWithdrawalExecutor,
    rollupVersion: String(rollupVersion),
  } as OxideEnvTuple
  return {
    total,
    deposit,
    stack,
    tokenContract: token,
    tokenService,
    portal: d.portal,
    tuple,
    signer: teeSigner,
  }
}

export async function prepareFrozenMetadataSource(
  sandbox: OxideTokenSandbox,
  user: ObsidionAccount,
  chain: SourceChain,
  funds: FrozenFunds = "notes",
) {
  const source = await deploySourcePortal(sandbox, user, chain)
  const send = async (amount: bigint) => {
    const sent = await source.tokenService.sendToken(user.getAddress(), amount.toString(), {
      userAccount: user,
      useRawAmount: true,
      resolveSpendMetadata: await user.makeSpendMetadataResolver(),
      resolveDepositSpendMetadata: await user.makeDepositSpendMetadataResolver(),
    })
    await sent.txPromise
  }
  const deposit = (amount: bigint) =>
    l1DepositAndClaimPrivateBalance({
      oxideStack: source.stack,
      wallet: chain.wallet,
      recipient: user.getAddress(),
      amount,
      sharedSecretFr: Fr.random(),
      tokenContract: source.tokenContract,
      nodeUrl: chain.nodeUrl,
    })
  const descriptors = [source.deposit]
  if (funds === "notes") {
    await send(FROZEN_NOTES[0])
    descriptors.push(await deposit(SPENT_AFTER_FREEZE))
  } else {
    descriptors.push(await deposit(SECOND_DEPOSIT))
  }
  await waitForProvenBlock(
    chain.node,
    nodeDebug(chain.nodeUrl),
    Number(await chain.node.getBlockNumber()),
  )
  const unprocessed = await l1PortalDeposit({
    oxideStack: source.stack,
    recipient: user.getAddress(),
    amount: UNPROCESSED_DEPOSIT,
    sharedSecretFr: Fr.random(),
  })
  descriptors.push(unprocessed)
  const { publicClient } = source.stack
  await makeRollupNonCanonical(
    createExtendedL1Client([L1_URL], source.stack.relayerPrivateKey, foundry),
    source.stack.l1Deployment.portal,
    L1_URL,
  )
  await source.portal.freeze({ waitForReceipt: true })
  await (publicClient as never as { request(args: unknown): Promise<unknown> }).request({
    method: "anvil_mine",
    params: [`0x${FINALITY_BLOCKS.toString(16)}`],
  })
  const {
    refundable: [classified],
  } = await readRefundableFrozenDeposits({
    portal: source.portal,
    node: chain.node,
    depositMetadata: await (await user.makeDepositSpendMetadataResolver())(user.getAddress()),
    descriptors: [unprocessed],
  })
  if (classified?.kind !== "unprocessed-deposit")
    throw new Error(`The freeze left the deposit ${classified?.kind ?? "unrefundable"}`)
  if (funds === "notes") {
    await send(FROZEN_NOTES[0] + FROZEN_NOTES[1] + SPENT_AFTER_FREEZE / 2n)
    const spent = descriptors[1]!
    const [consumed] = await readSipaDepositsConsumed(
      chain.node,
      {
        l2Token: AztecAddress.fromStringUnsafe(source.tuple.l2Token),
        masterNullifierHidingKey: (
          await (
            await user.makeDepositSpendMetadataResolver()
          )(user.getAddress())
        ).masterNullifierHidingKey,
      },
      [spent.messageKey as Hex],
    )
    if (!consumed) throw new Error("The post-freeze spend did not consume the deposit")
  }
  const notes = await readRefundableFrozenNotes({
    portal: source.portal,
    token: await source.tokenService.getTokenContract(),
    node: chain.node,
    owner: user.getAddress(),
    resolveSpendMetadata: await user.makeSpendMetadataResolver(),
  })
  return {
    ...source,
    notes,
    descriptors,
    total:
      source.total +
      (funds === "notes" ? SPENT_AFTER_FREEZE : SECOND_DEPOSIT) +
      UNPROCESSED_DEPOSIT,
  }
}
