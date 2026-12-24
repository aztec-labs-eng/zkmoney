/**
 * The ClaimFPC that sponsors the CLI's burns: a test ClaimFPC with an open rail on the sandbox's
 * RelayLedger. The CLI deploys one per state dir, with fee juice, and keeps it a relay balance. An
 * account subscribes to the rail in its first burn.
 */
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import {
  RelayLedgerContract,
  ensureContractRegisteredInPXE,
  getRelayLedgerArtifact,
} from "@obsidion/contracts"
import { WalletError } from "@obsidion/core/errors"
import type { ClaimSponsorContext, ReleaseOffer } from "@obsidion/sdk"
import type { PublicClient } from "viem"
import { foundry } from "viem/chains"
import { atomicWrite } from "../lib/atomicWrite.js"
import { SANDBOX_RELAY_BALANCE, depositRelayBalance } from "../lib/sandboxRelay.js"
import { fundedDepositorKey } from "../lib/sandboxTokenDeposit.js"
import type { createAztecDeploymentWallet } from "../sandboxDeploymentWallet.js"
import type { AccountEnv } from "./account.js"

/** What a burn takes from the CLI's ClaimFPC. */
export interface Exits {
  /** `user`'s sponsor: it subscribes `user` in its first batch, and spends the allowance after. */
  sponsor(user: AztecAddress): Promise<ClaimSponsorContext>
  /** What a burn offers its release now; `domain` is its portal's. */
  offer(domain: ReleaseOffer["domain"]): Promise<ReleaseOffer>
}

/** The wallet that deploys and funds the ClaimFPC: a prefunded account's, on the SponsoredFPC. */
export type ExitDeployer = Pick<
  Awaited<ReturnType<typeof createAztecDeploymentWallet>>,
  "wallet" | "from" | "paymentMethod"
>

/** Where the state dir keeps the address of its ClaimFPC. */
export const claimFpcPath = (stateDir: string) => join(stateDir, "claim-fpc.json")

/**
 * The state dir's ClaimFPC on the served sandbox. Deploys one where the dir keeps none that the node
 * holds with the config this CLI builds, and deposits a relay balance where the ledger holds less
 * than one account's daily allowance.
 */
export async function openExits(
  { stateDir, served }: AccountEnv,
  deployer: ExitDeployer,
  l1: PublicClient,
): Promise<Exits> {
  const { wallet, from, paymentMethod } = deployer
  const { relayLedger, relayVault } = served.main.tuple
  if (!relayLedger || !relayVault)
    throw new WalletError("config.invalid", "the sandbox's deployment names no aztec-relay")
  // The sdk's fixtures read the L1's URL from the environment as they load.
  process.env.SANDBOX_L1_RPC_URL = served.l1RpcUrl
  const fixtures = await import("../../../../sdk/test/utils/relay/sponsoredExit.js")
  const ledger = AztecAddress.fromStringUnsafe(relayLedger)
  const path = claimFpcPath(stateDir)

  const kept = async () => {
    if (!existsSync(path)) return undefined
    const { address } = JSON.parse(readFileSync(path, "utf8")) as { address: string }
    return fixtures.exitFpcAt(wallet.node, AztecAddress.fromStringUnsafe(address), ledger)
  }
  const deployed = async () => {
    // A prefunded account is a `BaseAccount`; the deployment wallet types it as its interface.
    const fpc = await fixtures.setupExitFpc(wallet, from as BaseAccount, paymentMethod, ledger)
    atomicWrite(path, `${JSON.stringify({ address: fpc.fpcAddress.toString() })}\n`)
    return fpc
  }
  const fpc = (await kept()) ?? (await deployed())

  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, ledger, getRelayLedgerArtifact)
  const { result: balance } = await RelayLedgerContract.at(
    ledger,
    await getRelayLedgerArtifact(),
    wallet,
  )
    .methods.balance_of(fpc.fpcAddress)
    .simulate({ from: from.getAddress() })
  if (BigInt(balance as bigint) < fixtures.EXIT_RAIL_ALLOWANCE)
    await depositRelayBalance({
      client: createExtendedL1Client(
        [served.l1RpcUrl],
        await fundedDepositorKey(served.l1RpcUrl),
        foundry,
      ),
      node: wallet.node,
      nodeUrl: served.nodeUrl,
      l2: deployer,
      relay: { relayLedger, relayVault },
      app: fpc.fpcAddress,
      amount: SANDBOX_RELAY_BALANCE,
    })

  return {
    sponsor: (user) => fixtures.exitSponsor(wallet, fpc, user),
    offer: (domain) => fixtures.readExitOffer(wallet.node, l1, domain),
  }
}
