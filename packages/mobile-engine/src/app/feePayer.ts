// Which account pays a batch's network fee for the signed-in account: front-core's fee-payer rule
// over what the page signed in with (docs/mobile/README.md, "A rotated account").
import { WalletError } from "@obsidion/core/errors"
import {
  createKeyedTurn,
  holdsSubscription,
  sponsorAccounts,
  withFeePayer,
  type Database,
  type FeePayerEntry,
  type SponsorAccounts,
  type SponsorSession,
  type SubscriptionChecks,
} from "@obsidion/front-core/headless"
import type {
  AlphaAuthProvider,
  ClaimSponsorContext,
  ObsidionAccount,
  ObsidionWallet,
} from "@obsidion/sdk"
import type { SignInChain, SignedIn } from "./signIn"

export interface FeePayerDeps {
  wallet: ObsidionWallet
  subscriptionChecks: Pick<SubscriptionChecks, "held">
  found: SignedIn
  /** The passkey that signed in. */
  credentialId: string
  /** The signed-in account, and the signer it was opened with. */
  acting: ObsidionAccount
  signer: AlphaAuthProvider
  /** A signer over the app's passkey for the account of `passkeys`, which `pubkeyHex` signs for. */
  signerFor(pubkeyHex: string, passkeys: readonly string[]): AlphaAuthProvider
  /** Where the account's fee payer on each ClaimFPC is kept. */
  db: Database
}

const FEE_PAYERS = "byFpc"

const parse = (saved: string | undefined) =>
  saved === undefined ? undefined : (JSON.parse(saved) as Record<string, FeePayerEntry>)

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * The payer and acting account of each sponsored batch of the signed-in account, as the web
 * wallet's are. A rotated account pays through the first single-key account of its keys that holds
 * the rail's note, which the page registers in the PXE and records per ClaimFPC; every other
 * account pays itself.
 */
export function feePayerAccounts(
  deps: FeePayerDeps,
): (sponsor: ClaimSponsorContext) => Promise<SponsorAccounts> {
  const { found, wallet } = deps
  const record = (feePayer: Record<string, FeePayerEntry> | undefined) => ({
    credentialId: deps.credentialId,
    l2Address: found.address,
    pubkey: found.pubkeyHex,
    passkeySet: [...found.passkeys],
    ...(feePayer && { feePayer }),
  })
  const session: SponsorSession = {
    accountRecord: async (l2Address) =>
      same(l2Address, found.address) ? record(parse(await deps.db.get(FEE_PAYERS))) : undefined,
    sessionKeys: async () => ({ secretKey: found.msk, authProvider: deps.signer }),
    providerFor: ({ pubkeyHex, passkeys }) => deps.signerFor(pubkeyHex, passkeys),
    recordFeePayer: (_credentialId, fpc, payer) =>
      deps.db.write(async (w) => {
        const feePayer = withFeePayer(record(parse(await w.get(FEE_PAYERS))), fpc, payer)
        w.put(FEE_PAYERS, JSON.stringify(feePayer))
      }),
  }
  const registering = createKeyedTurn()
  return (sponsor) =>
    sponsorAccounts(
      {
        wallet,
        session,
        registering,
        // One sign-in opens one account per page, so its signer never changes under a payment.
        sessionChanged: () =>
          new WalletError("invariant", "the page's signer changed while it found the fee payer"),
        holdsSubscription: (account) =>
          holdsSubscription(
            { subscriptionChecks: deps.subscriptionChecks, wallet },
            sponsor,
            account,
          ),
      },
      deps.acting,
      sponsor,
    )
}

/**
 * The accounts of the signed-in account the PXE may hold: its own and, once it has rotated, the
 * single-key account of each of its keys, through which it can pay its fees.
 */
export async function ownAddresses(
  found: Pick<SignedIn, "msk" | "address" | "passkeys">,
  deriveAddress: SignInChain["deriveAddress"],
): Promise<string[]> {
  if (found.passkeys.length < 2) return [found.address]
  const previous = await Promise.all(found.passkeys.map((key) => deriveAddress(found.msk, [key])))
  return [found.address, ...previous]
}
