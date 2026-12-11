/** The unlocked session's keys, and what tells whether a registration's broadcast mined. */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { fetchSipaEvents, type ObsidionWallet } from "@obsidion/sdk"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { pubkeyHexFrom } from "../../oxide/oxideWebAuthn"
import type { SipaDeposits } from "../deposits/sipaDeposits"
import type { KeyedSession, OnboardingKeys } from "./onboardingKeys"
import { requireTupleField, type RegistrationPage } from "./registrationFacts"
import type { PendingRegistrationRecord } from "./registrationRecord"

/** The unlocked session's keys without a ceremony; undefined while locked. */
export async function unlockedSessionKeys(
  session: KeyedSession,
  wallet: ObsidionWallet,
): Promise<OnboardingKeys | undefined> {
  const keys = await session.auth.sessionKeys()
  if (!keys) return undefined
  const { secretKey, authProvider } = keys
  const [x, y] = await authProvider.getPubkeys()
  return {
    account: await wallet.createObsidionAccount(secretKey, authProvider),
    secretKey,
    authProvider,
    pubkeyHex: pubkeyHexFrom(x, y),
  }
}

/**
 * Whether the record's broadcast mined, from `sinceBlock` on when given (a republish): the `SIPA`
 * event it sends this wallet is in the PXE, matched by the salt and intent the deposit rail seeded.
 * The salt alone is the name's, so it also matches the event of another address for the same name
 * at another fee. Throws when it cannot tell (an unseeded record, a failed event read) so the tick
 * spends nothing.
 */
export async function registrationBroadcastSeen(
  deposits: Pick<SipaDeposits, "get">,
  record: PendingRegistrationRecord,
  { chain }: Pick<RegistrationPage, "chain">,
  wallet: ObsidionWallet,
  sinceBlock?: number,
): Promise<boolean> {
  const deposit = await deposits.get(record.sipaAddress)
  const salt = deposit?.messageSecret
  const intentHash = deposit?.origin?.intentHash
  if (!salt || !intentHash)
    throw new WalletError("unknown", `registration deposit ${record.sipaAddress} is not seeded`)
  const tuple = await chain.oxideTuple.read()
  return sipaEventSeen(wallet, tuple, record.l2Address, { salt, intentHash }, sinceBlock)
}

/**
 * Whether `recipient`'s PXE holds the `SIPA` event a broadcast sent it for the address committed to
 * `intentHash` under `salt`, from `sinceBlock` on when given. It reads at the chain head, so a
 * broadcast in the last block counts.
 */
export async function sipaEventSeen(
  wallet: Pick<ObsidionWallet, "getPrivateEvents" | "atAnchor">,
  tuple: OxideEnvTuple,
  recipient: string,
  { salt, intentHash }: { salt: string; intentHash: string },
  sinceBlock?: number,
): Promise<boolean> {
  const { value: events } = await wallet.atAnchor(
    () =>
      fetchSipaEvents(
        wallet,
        AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2Token")),
        AztecAddress.fromStringUnsafe(recipient),
        sinceBlock === undefined ? undefined : { fromBlock: BlockNumber(sinceBlock) },
      ),
    { fresh: true },
  )
  return events.some(
    (event) =>
      event.sharedSecretSalt.toString().toLowerCase() === salt.toLowerCase() &&
      event.intentHash.toLowerCase() === intentHash.toLowerCase(),
  )
}
