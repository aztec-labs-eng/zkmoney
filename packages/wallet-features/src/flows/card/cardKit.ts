import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { WalletError } from "@obsidion/core/errors"
import { accountKitOf, type AccountKit } from "@obsidion/front-core/headless"
import { deriveCardAuthKey } from "@obsidion/card/cardAuth"
import { CardClient } from "@obsidion/card/cardClient"
import { SimulatorClient } from "@obsidion/card/simulator"
import { VaultClient, type CardProgram, type VaultArtifactSource } from "@obsidion/card/vaultClient"
import type { CardConfig } from "../../card/cardConfig"
import { openVaultRunner, type CardRunSession } from "./vaultRunner"

/** What the card flows run with: the card-api, the Vault, and the session's wallet. */
export interface CardKit {
  config: CardConfig
  session: CardRunSession
  account: AccountKit
  /** The account's L2 address, 0x hex. */
  address: string
  client: CardClient
  vault: VaultClient
  /** The token's decimals, for amounts. */
  decimals: number
  /** Whether this kit already bound the card auth key. */
  bound: { done: boolean }
  /** The provider simulator's client, only in test mode. */
  simulator: SimulatorClient | undefined
}

/** The Card System's program values as typed addresses. Absent settings fail as "not configured". */
export function programOf(config: CardConfig): CardProgram {
  const p = config.program
  if (!p) throw new WalletError("card.notConfigured")
  return {
    token: AztecAddress.fromStringUnsafe(p.token),
    settlement: AztecAddress.fromStringUnsafe(p.settlement),
    signerRegistry: AztecAddress.fromStringUnsafe(p.signerRegistry),
    cosigner: p.cosigner,
    senders: (p.senders ?? []).map((a) => AztecAddress.fromStringUnsafe(a)),
    defaultCaps: { perTxn: BigInt(p.caps.perTxn), perDay: BigInt(p.caps.perDay) },
  }
}

/**
 * Builds the kit on the real session: the account secret (MSK) from the page's auth service, the
 * passkey signer through the session's account, the wallet's PXE and node, and the wallet's
 * sponsored send path. A locked session throws `account.locked`: nothing signs without the secret.
 */
export async function openCardKit(
  session: CardRunSession,
  config: CardConfig,
  artifact: VaultArtifactSource,
  signal?: AbortSignal,
): Promise<CardKit> {
  const account = await accountKitOf(session, signal)
  const msk = await session.auth.getSecretKey()
  if (!msk) throw new WalletError("account.locked", "no master secret for the card")
  const address = account.account.getAddress()
  const key = await deriveCardAuthKey(msk)
  const token = await account.tokenService.fetchTokenInformation()
  return {
    config,
    session,
    account,
    address: address.toString(),
    client: new CardClient({ baseUrl: config.apiUrl, account: address.toString(), key }),
    vault: new VaultClient({
      wallet: account.wallet,
      msk,
      controller: address,
      program: programOf(config),
      artifact,
      runner: openVaultRunner(session, account),
    }),
    decimals: token.decimals,
    bound: { done: false },
    simulator: config.sandbox ? new SimulatorClient({ baseUrl: config.simulatorUrl }) : undefined,
  }
}
