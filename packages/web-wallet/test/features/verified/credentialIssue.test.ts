// @vitest-environment node
/** A credential `issue` goes out as one sponsored call that the payer's subscription pays for. */
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Capsule } from "@aztec-labs/stdlib/tx"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { Session } from "@obsidion/front-core"
import { RAIL_REGISTERED, getHardcodedArtifact } from "@obsidion/sdk"
import { credentialIssue } from "@obsidion/wallet-features/flows/verified/credentialIssue"
import { openTestSession } from "../../support/session"
import { checksHolding } from "../../support/sponsors"
import { sendLikeTheWallet, type WalletSendOptions } from "../../support/submitBoundary"
import { closeTestSession } from "../../support/page"

const FPC = AztecAddress.fromStringUnsafe(`0x${"0a".repeat(32)}`)
const USER = AztecAddress.fromStringUnsafe(`0x${"0b".repeat(32)}`)
const PAYER = AztecAddress.fromStringUnsafe(`0x${"0d".repeat(32)}`)
const CREDENTIALS = `0x${"0e".repeat(32)}`
const EVALUATOR = AztecAddress.fromStringUnsafe(`0x${"0f".repeat(32)}`)
const POLICY = (2n ** 128n - 1n).toString()
const TX = `0x${"0c".repeat(32)}`
const BY_ANY_ROOT = "0x132c3179e1b98a786a84be2824a607a50271804d108870905f64b3e80fb5e141"
const ZERO = `0x${"00".repeat(32)}`
/** A network zkPassport keeps a registry on: Aztec's testnet. */
const TESTNET = { chainId: 11155111, rollupVersion: 679261766 }

/** The deployment's ClaimFPC with its registered rail open to any call. */
const contractService = {
  getConfiguredClassId: () => undefined,
  getContractRecord: async () => ({
    address: FPC,
    meta: {
      policyManifest: {
        version: 2,
        depth: 6,
        rails: [
          {
            name: RAIL_REGISTERED,
            gate: "nameClaim",
            policy: {
              root: BY_ANY_ROOT,
              entries: [{ kind: 4, target: ZERO, selector: ZERO, maxFee: "20160000000000000000" }],
            },
          },
        ],
      },
    },
  }),
  getArtifactForContract: () => getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc),
}

const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
const auth = {
  accountRecord: async () => undefined,
  sessionKeys: async () => ({ secretKey: new Fr(123n), authProvider }),
}
const account = { getAddress: () => USER, getAuthProvider: () => authProvider }

/** `get_policy`'s return: 7 fields of config and 2 of status, then the terms, evaluator first. */
const policyFields = [...Array(9).fill(Fr.ZERO), EVALUATOR.toField(), ...Array(11).fill(Fr.ZERO)]

/** A wallet whose PXE and node hold every contract, zkPassport's registry included. */
function fakeWallet() {
  const sent: {
    payload: { calls: { name: string; args: Fr[] }[]; capsules: Capsule[] }
    options: Record<string, unknown>
  }[] = []
  const wallet = {
    pxe: {
      getContractArtifact: async () => ({}),
      getContractInstance: async () => ({ originalContractClassId: Fr.ONE }),
    },
    node: {
      getChainId: async () => TESTNET.chainId,
      getVersion: async () => TESTNET.rollupVersion,
      getContract: async () => ({ currentContractClassId: { equals: () => true } }),
      getTxReceipt: async () => Promise.reject(new Error("no receipt")),
    },
    getContractMetadata: async () => ({ instance: {} }),
    getContractClassMetadata: async () => ({ isArtifactRegistered: true }),
    registerSender: async () => {},
    simulateTx: async () => ({
      getPublicReturnValues: () => [{ values: policyFields }],
      offchainEffects: [],
      publicInputs: { constants: { anchorBlockHeader: { globalVariables: { timestamp: 0n } } } },
    }),
    sendTx: async (payload: never, options: WalletSendOptions & Record<string, unknown>) => {
      sent.push({ payload, options })
      await sendLikeTheWallet(options, TX, () => {})
    },
  }
  return { wallet, sent }
}

const primed = { tuple: { rollupVersion: "1", ensDomain: "zk.money" } as never }
afterEach(closeTestSession)

describe("credentialIssue", () => {
  let session: Session
  let sent: ReturnType<typeof fakeWallet>["sent"]
  beforeEach(() => {
    const fake = fakeWallet()
    sent = fake.sent
    session = openTestSession({ auth, primed, wallet: fake.wallet, account, contractService })
    session.subscriptionChecks = checksHolding(true)
  })

  it("spends the payer's note when another account of the wallet holds it", async () => {
    const payer = { getAddress: () => PAYER }
    const accounts = async () => ({ payer, acting: account })
    const page = { ...session.page, sponsors: { ...session.page.sponsors, accounts } }
    const paying = Object.assign(Object.create(session), { page })
    const proof = { capsules: [{ slot: 1, fields: ["0x01"] }] }

    await credentialIssue(paying, { credentials: CREDENTIALS, policyId: POLICY })(
      proof,
      "credential_1",
    )

    const [{ payload, options }] = sent
    // The FPC's `user` is `sponsor`'s last argument.
    expect(payload.calls[0]!.args.at(-1)).toEqual(PAYER.toField())
    // The policy's evaluator reads the proof, so the capsules are at its address.
    expect(payload.capsules.map((c) => c.contractAddress)).toEqual([EVALUATOR])
    expect(options).toMatchObject({ sendMessagesAs: USER, additionalScopes: [PAYER, USER] })
  })
})
