import { AztecAddress } from "@aztec/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import type { ViemClient } from "@aztec/ethereum/types"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { OxidePortalContract } from "@oxide/l1-contracts"
import type { Address } from "viem"
import { TokenService } from "../../../../sdk/src/services/TokenService.js"
import type { ObsidionAccount } from "../../../../sdk/src/obsidion/alpha/account/ObsidionAccount.js"
import { readRefundableFrozenNotes } from "../../../../sdk/src/services/FrozenNotesMigrationRuntime.js"
import { setupAdditionalPXE } from "../../../../sdk/test/utils/helper.js"
import type { OxideTokenSandbox } from "../../../../sdk/test/utils/oxideTokenSandbox.js"
import {
  RUNNER_CALL,
  type RunnerSource,
  cutOverRunnerSource,
  hostTeeSigner,
  sourcePortalSigner,
  spawnRunnerSource,
  startRunnerSource,
} from "../../../../tooling/sandbox-env/test/oxideRunner.js"
import { FROZEN_NOTES } from "./frozenSource"
import type { SourceChain } from "./liveSource"

const L1_RPC_URL = "http://localhost:8545"

/**
 * The oxide v5 release as the source, run by its own source runner on the sandbox's anvil: its rollup, reached through
 * its own test wallet, and its portal on the destination's funding token. The host holds the portal's TEE signer.
 */
export async function startRunnerSourceChain(sandbox: OxideTokenSandbox, artifacts: string) {
  const runner = await spawnRunnerSource(artifacts)
  try {
    const signer = hostTeeSigner()
    const start = await startRunnerSource(runner, {
      l1RpcUrl: L1_RPC_URL,
      underlying: sandbox.oxideStack.l1Deployment.testToken as Address,
      signer,
    })
    const node = createAztecNodeClient(start.nodeUrl!)
    const chain: SourceChain = {
      ...(await setupAdditionalPXE(node, `pxe-source-${Date.now()}`)),
      node,
      nodeUrl: start.nodeUrl!,
      rollupVersion: BigInt(start.rollupVersion),
    }
    return { runner, start, signer, chain }
  } catch (error) {
    // The caller never receives the runner, so it stops here.
    await stopRunnerSource(runner)
    throw error
  }
}

/**
 * The runner gives `user` the frozen notes of FROZEN_NOTES, one scenario each, in a proven block. Then the sandbox
 * rollup becomes canonical in the source Registry, and the runner freezes the portal. The result has the shape of
 * `prepareFrozenMetadataSource`.
 */
export async function prepareRunnerFrozenSource(
  sandbox: OxideTokenSandbox,
  user: ObsidionAccount,
  { runner, start, signer, chain }: Awaited<ReturnType<typeof startRunnerSourceChain>>,
) {
  const [entry] = start.portals
  const seed = await runner.runner.call(
    "seed",
    {
      scenarios: FROZEN_NOTES.map((amount, i) => ({
        id: `frozen-note-${i}`,
        portal: entry!.label,
        recovery: "frozen-notes" as const,
        amount: String(amount),
        notes: 1,
        owner: user.getAddress().toString(),
      })),
    },
    RUNNER_CALL,
  )
  await chain.wallet.registerSender(AztecAddress.fromStringUnsafe(seed.scenarios[0]!.sender!))
  await cutOverRunnerSource(runner, {
    l1RpcUrl: L1_RPC_URL,
    start,
    destinationRollup: (
      await sandbox.node.getNodeInfo()
    ).l1ContractAddresses.rollupAddress.toString() as Address,
  })
  const portal = new OxidePortalContract(
    sandbox.oxideStack.publicClient as unknown as ViemClient,
    entry!.portal as Address,
  )
  const tokenService = await TokenService.create(
    chain.wallet,
    user,
    AztecAddress.fromStringUnsafe(entry!.l2Token),
  )
  const notes = await readRefundableFrozenNotes({
    portal,
    token: await tokenService.getTokenContract(),
    node: chain.node,
    owner: user.getAddress(),
    resolveSpendMetadata: await user.makeSpendMetadataResolver(),
  })
  const tuple = {
    portal: entry!.portal,
    token: entry!.underlying,
    l2Token: entry!.l2Token,
    plainWithdrawalExecutor: entry!.plainWithdrawalExecutor,
    rollupVersion: start.rollupVersion,
  } as OxideEnvTuple
  return {
    total: FROZEN_NOTES.reduce((sum, amount) => sum + amount, 0n),
    tokenService,
    portal,
    tuple,
    signer: sourcePortalSigner(signer, start),
    notes,
  }
}

export async function stopRunnerSource(runner: RunnerSource | undefined) {
  await runner?.runner.shutdown(RUNNER_CALL).catch(() => runner.runner.kill())
}
