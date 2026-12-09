// @vitest-environment node
/**
 * A sign-up whose broadcast never landed, restarted on a fresh browser: the backup its first run
 * added, picked again, rebuilds the first key set, so the account and its registration address are
 * the first run's at the same fee. Any other backup derives other ones. The account address is the
 * real contract derivation, and the registration address the real deriver over a stubbed L1.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { Address, Hex, PublicClient } from "viem"
import { describe, expect, it } from "vitest"
import { bytesToHex, runExistingBackupAssertion } from "@obsidion/passkey-web"
import { FakePasskeyCeremony } from "../support/fakePasskeyCeremony"
import { accountOf, serviceOver, signInHooks } from "../support/freshBrowserSignIn"
import { defaultConfig } from "../support/page"

const { composeWireNameHash, createRegistrationSipaDeriver, deriveRegistrationAddress } =
  await import("@obsidion/front-core")
const {
  ContractService,
  DEFAULT_CONTRACTS,
  ObsidionAccountContractManager,
  alphaPasskeySet,
  getHardcodedArtifact,
} = await import("@obsidion/sdk")
const { computeSIPAAddress } = await import("@obsidion/l1-contracts/sipa_factory.js")

signInHooks()

const IMPLEMENTATION = `0x${"b2".repeat(20)}` as Address
const TUPLE = {
  rollupVersion: "1",
  registry: `0x${"22".repeat(20)}`,
  ensDomain: "zkmoney.eth",
  token: `0x${"44".repeat(20)}`,
  portal: `0x${"12".repeat(20)}`,
  registrationSIPAFactory: `0x${"13".repeat(20)}`,
  forwardingTable: `0x${"14".repeat(20)}`,
  accountFactory: `0x${"11".repeat(20)}`,
}
const ENV = {
  registry: TUPLE.registry as Address,
  factory: TUPLE.accountFactory as Address,
  ensDomain: TUPLE.ensDomain,
  resolverOperator: `0x${"f9".repeat(20)}` as Address,
  rollupVersion: 1n,
  l1ChainId: 11155111,
  feeToken: TUPLE.token as Address,
  namePortalRecipient: `0x${"00".repeat(32)}` as Hex,
  entryPoint: `0x${"43".repeat(20)}` as Address,
}
/** L1 as the SIPA factory answers it: its implementation, and the clone address it predicts. */
const publicClient = {
  readContract: async ({
    address,
    functionName,
    args,
  }: {
    address: Address
    functionName: string
    args: readonly [Hex, Hex, boolean]
  }) =>
    functionName === "predictSIPA"
      ? computeSIPAAddress(address, {
          implementation: IMPLEMENTATION,
          intentHash: args[0],
          recoveryCommitment: args[1],
          resweepable: args[2],
        })
      : IMPLEMENTATION,
} as unknown as PublicClient
const deriver = createRegistrationSipaDeriver({ publicClient, env: ENV, tuple: TUPLE as never })
const FEE = 5n * 10n ** 18n
const NAME_HASH = composeWireNameHash("cris", ENV.ensDomain)

/** The account address the master secret and the key set derive, as the wallet derives it. */
async function accountAddress(msk: Fr, keys: readonly string[]): Promise<string> {
  const contractName = DEFAULT_CONTRACTS.obsidionAccountAlpha
  const manager = await ObsidionAccountContractManager.create(msk, await alphaPasskeySet(keys), {
    artifact: await getHardcodedArtifact(contractName),
    contractName,
    pxe: undefined as never,
    contractService: new ContractService(undefined, undefined, undefined, defaultConfig.network, {
      source: "local-ledger",
    }),
  })
  return (await manager.getCompleteAddress()).address.toString()
}

/** The account and registration address of a sign-up over `keys`, the sign-up passkey's first. */
async function registration(msk: Fr, keys: readonly string[]) {
  const l2Address = await accountAddress(msk, keys)
  const { derivation } = await deriveRegistrationAddress(
    { masterSecret: msk, l2Address: l2Address as Hex, deriveRegistrationSipa: deriver },
    accountOf(msk),
    NAME_HASH,
    FEE,
  )
  return { l2Address, sipaAddress: derivation.sipaAddress }
}

/** The first browser's sign-up with a backup, and another passkey the same manager holds. */
async function signedUp() {
  const ceremony = new FakePasskeyCeremony({ route: "local", manager: "icloud" })
  const root = await serviceOver(ceremony).createPasskey("@cris")
  const backup = await serviceOver(ceremony).createPasskey("@cris")
  const other = await serviceOver(ceremony).createPasskey("@cris")
  const otherAccount = await serviceOver(ceremony).createPasskey("@dana")
  const first = await registration(root.secretKey, [root.pubkey, backup.pubkey])
  /** The restart's pick on a browser that holds nothing, answered by `credentialId`. */
  const pick = async (credentialId: string) => {
    ceremony.opts.assertOverride = () => credentialId
    const picked = await serviceOver(ceremony).pickExistingBackup(
      runExistingBackupAssertion,
      ceremony,
      { signUpCredentialId: root.credentialId, tag: "@cris" },
    )
    return registration(root.secretKey, [root.pubkey, bytesToHex(picked.created.pubkey)])
  }
  return { root, backup, other, otherAccount, first, pick }
}

describe("a restarted sign-up's existing backup", () => {
  it("picked again at an unchanged fee derives the first account and registration address", async () => {
    const { backup, first, pick } = await signedUp()
    expect(await pick(backup.credentialId)).toEqual(first)
  })

  it("is the backup the first run added: another derives another account and address", async () => {
    const { other, first, pick } = await signedUp()
    const restarted = await pick(other.credentialId)
    expect(restarted.l2Address).not.toBe(first.l2Address)
    expect(restarted.sipaAddress).not.toBe(first.sipaAddress)
  })

  it("is never another account's passkey: the master key is not sealed to it", async () => {
    const { otherAccount, pick } = await signedUp()
    await expect(pick(otherAccount.credentialId)).rejects.toMatchObject({
      code: "passkey.existingBackupRefused",
      data: { kind: "other-account" },
    })
  })
})
