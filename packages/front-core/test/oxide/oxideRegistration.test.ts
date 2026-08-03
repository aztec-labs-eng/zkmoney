import { describe, expect, it, vi } from "vitest"
import {
  decodeAbiParameters,
  decodeFunctionData,
  parseAbiParameters,
  slice,
  type Address,
  type Hex,
  zeroAddress,
} from "viem"
import {
  DUMMY_K1_SIGNATURE,
  OxideAccountAbi,
  encodeAccountInitCode,
  encodeAddAuthKey,
  encodeExecuteBatch,
  encodeSetData,
  encodeUserSignup,
  signK1UserOpHash,
  type DomainAuthArg,
  type UserArg,
} from "@oxide/l1-contracts"

import {
  runOxideRegistration,
  waitForUserOpReceipt,
  type OxideRegistrationDeps,
} from "../../src/oxide/oxideRegistration"
import {
  AccountServiceError,
  type SponsorResponse,
  type UserOpJson,
} from "../../src/oxide/accountServiceClient"
import { deriveBootstrapKey, deriveStealthKey } from "../../src/oxide/oxideAccountKeys"
import { composeWireNameHash } from "../../src/core/services/wireDomain"
import { buildXmtpBinding, deriveXmtpSigner, verifyXmtpBinding } from "@obsidion/sdk"
import { XMTP_KV_KEY } from "@obsidion/core/oxide"

const OXIDE_ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
const OTHER_ACCOUNT = "0x00000000000000000000000000000000000000bb" as Address
const REGISTRY = "0x0000000000000000000000000000000000000001" as Address
const FACTORY = "0x0000000000000000000000000000000000000002" as Address
const ENTRYPOINT = "0x0000000000000000000000000000000000000003" as Address
const RESOLVER = "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871" as Address
const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex
const SECRET = { toString: () => `0x${"11".repeat(32)}` }

const R1KEY = { qx: `0x${"33".repeat(32)}` as Hex, qy: `0x${"44".repeat(32)}` as Hex }
// The value the local reader derives for the final (sponsored, unsigned) op — the flow signs it.
// A real 32-byte hash: the k1 signer actually hashes it.
const USER_OP_HASH = `0x${"ab".repeat(32)}` as Hex
// A valid 65-byte hex domain signature. Must be real hex (not a DOMAIN_SIG placeholder) because the
// XMTP-publish tests decode the batch callData, which requires every embedded field to be hex.
const DOMAIN_SIG = `0x${"ce".repeat(65)}` as Hex
const AUTH_KEY_ENTRY = { key: R1KEY, metadata: "0x" as Hex }
// The sponsored fields the server fixes — all four are adopted into the local op verbatim.
const SPONSORED: SponsorResponse = {
  accountGasLimits: `0x${"06".repeat(32)}`,
  preVerificationGas: "50000",
  gasFees: `0x${"07".repeat(32)}`,
  paymasterAndData: "0xbeef",
  validUntil: "0",
  validAfter: "0",
}
const RECEIPT = { txHash: `0x${"dd".repeat(32)}` as Hex, success: true }

function makeDeps() {
  const readUserAddress = vi.fn<[Address, Hex], Promise<Address>>()
  readUserAddress.mockResolvedValueOnce(zeroAddress).mockResolvedValue(OXIDE_ACCOUNT)
  const accountService = {
    signDomain: vi.fn(async () => ({ signature: DOMAIN_SIG as Hex, nonce: "1", deadline: "999" })),
    sponsor: vi.fn(async () => SPONSORED),
    bundle: vi.fn(async () => ({ userOpHash: USER_OP_HASH })),
    receipt: vi.fn(async () => ({ receipt: RECEIPT })),
  }
  const l1 = {
    predictAccountAddress: vi.fn(async () => OXIDE_ACCOUNT),
    getAccountNonce: vi.fn(async () => 0n),
    readUserAddress,
    getUserOpHash: vi.fn(async () => USER_OP_HASH),
    getAuthKeys: vi.fn(async () => [AUTH_KEY_ENTRY]),
    // Fresh account by default → the op carries initCode.
    getCode: vi.fn(async () => undefined),
  }
  const attest = { ensureRegisteredKey: vi.fn(async () => "k1") }
  const deps = {
    tag: "alice",
    env: {
      registry: REGISTRY,
      factory: FACTORY,
      entryPoint: ENTRYPOINT,
      ensDomain: "oxidestaging.eth",
      resolver: RESOLVER,
      rollupVersion: 3n,
      l1ChainId: 11155111,
    },
    masterSecret: SECRET,
    l2Address: L2_ADDRESS,
    accountService,
    attest,
    r1Key: R1KEY,
    l1,
    sleep: async () => {},
  } as unknown as OxideRegistrationDeps
  return { deps, accountService, l1, attest }
}

/** The exact k1 signature the flow produces for a given userOpHash (bootstrap key over the hash). */
async function expectedK1Signature(hash: Hex): Promise<Hex> {
  return signK1UserOpHash(deriveBootstrapKey(SECRET), hash)
}

const CHAIN_ID = 11155111

/** The setData call the flow appends, publishing the XMTP binding for `account`. */
function expectedSetDataCall(secret: { toString(): string }, account: Address) {
  const xmtpMaterial = deriveXmtpSigner(secret.toString() as Hex)
  const binding = buildXmtpBinding({ xmtpMaterial, account, chainId: CHAIN_ID })
  return { target: account, value: 0n, data: encodeSetData(XMTP_KV_KEY, binding) }
}

/** Decode the trailing setData call (key + value) out of the sponsored executeBatch callData. */
function extractSetData(callData: Hex): { key: Hex; value: Hex } {
  const [, executionData] = decodeFunctionData({ abi: OxideAccountAbi, data: callData }).args as [
    Hex,
    Hex,
  ]
  const [calls] = decodeAbiParameters(
    parseAbiParameters("(address target,uint256 value,bytes data)[]"),
    executionData,
  ) as [readonly { target: Address; value: bigint; data: Hex }[]]
  const inner = decodeFunctionData({ abi: OxideAccountAbi, data: calls[calls.length - 1].data })
  return { key: inner.args[0] as Hex, value: inner.args[1] as Hex }
}

describe("runOxideRegistration — happy path (with r1 key: popup-free batch)", () => {
  it("drives attest → domain/sign → sponsor → k1-sign → bundle → receipt and registers", async () => {
    const { deps, accountService } = makeDeps()
    const result = await runOxideRegistration(deps)

    expect(result).toEqual({
      status: "registered",
      name: "alice.oxidestaging.eth",
      oxideAccount: OXIDE_ACCOUNT,
      claim: { signature: DOMAIN_SIG, nonce: "1", deadline: "999" },
    })

    // The bundled op is signed with a 65-byte k1 signature over the locally-derived hash —
    // no WebAuthn ceremony anywhere in the flow.
    expect(accountService.bundle).toHaveBeenCalledWith({
      keyId: "k1",
      userOpHash: USER_OP_HASH,
      userOp: expect.objectContaining({
        paymasterAndData: "0xbeef",
        signature: await expectedK1Signature(USER_OP_HASH),
      }),
    })
    // Inclusion is confirmed by polling the receipt for the bundled hash.
    expect(accountService.receipt).toHaveBeenCalledWith({ userOpHash: USER_OP_HASH })
  })

  it("deploys via initCode: a fresh account's op carries factory initCode + the dummy k1 sig", async () => {
    const { deps, accountService } = makeDeps()
    await runOxideRegistration(deps)

    const requested = (accountService.sponsor.mock.calls[0][0] as { userOp: UserOpJson }).userOp
    const bootstrap = deriveBootstrapKey(SECRET)
    expect(requested.initCode).toBe(encodeAccountInitCode(FACTORY, bootstrap.address as Address))
    // The sponsor estimates by simulating the signature verbatim, so the request carries a
    // dummy shaped like the real k1 sig.
    expect(requested.signature).toBe(DUMMY_K1_SIGNATURE)
  })

  it("skips initCode when the account is already deployed (resumed run)", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.getCode.mockReset().mockResolvedValue("0x6001")
    await runOxideRegistration(deps)
    const requested = (accountService.sponsor.mock.calls[0][0] as { userOp: UserOpJson }).userOp
    expect(requested.initCode).toBe("0x")
  })

  it("composes a three-call batch (userSignup + addAuthKey + setData) and post-checks the key", async () => {
    const { deps, accountService, l1 } = makeDeps()
    await runOxideRegistration(deps)

    const nameHash = composeWireNameHash("alice", "oxidestaging.eth")
    const stealth = deriveStealthKey(SECRET)
    const expectedUser: UserArg = {
      nameHash,
      l2Address: L2_ADDRESS,
      rollupVersion: 3n,
      stealthPublicKey: stealth.publicKey,
      resolver: RESOLVER,
    }
    const expectedDomainAuth: DomainAuthArg = { nonce: 1n, deadline: 999n, signature: DOMAIN_SIG }
    const expectedCallData = encodeExecuteBatch([
      { target: REGISTRY, value: 0n, data: encodeUserSignup(expectedUser, expectedDomainAuth) },
      { target: OXIDE_ACCOUNT, value: 0n, data: encodeAddAuthKey(R1KEY, "0x") },
      expectedSetDataCall(SECRET, OXIDE_ACCOUNT),
    ])

    expect(accountService.sponsor).toHaveBeenCalledWith({
      keyId: "k1",
      userOp: expect.objectContaining({ callData: expectedCallData, paymasterAndData: "0x" }),
    })
    // Post-verify confirms the r1 key landed.
    expect(l1.getAuthKeys).toHaveBeenCalledWith(OXIDE_ACCOUNT)
  })

  it("publishes a verifiable XMTP binding under the pinned key for the account", async () => {
    const { deps, accountService } = makeDeps()
    await runOxideRegistration(deps)

    const callData = (accountService.sponsor.mock.calls[0][0] as { userOp: UserOpJson }).userOp
      .callData as Hex
    const { key, value } = extractSetData(callData)
    expect(key.toLowerCase()).toBe(XMTP_KV_KEY.toLowerCase())
    // The published binding verifies for THIS account and recovers to the address the app's XMTP
    // client derives from the same secret (see the hex↔bigint parity guard in xmtpCrypto tests).
    const verified = await verifyXmtpBinding(value, { account: OXIDE_ACCOUNT, chainId: CHAIN_ID })
    expect(verified?.xmtpAddress).toBe(deriveXmtpSigner(SECRET.toString() as Hex).address)
  })

  it("raises the batch callGasLimit above the 300k default for the publish", async () => {
    const { deps, accountService } = makeDeps()
    await runOxideRegistration(deps)

    const op = (accountService.sponsor.mock.calls[0][0] as { userOp: UserOpJson }).userOp
    // accountGasLimits packs [verificationGasLimit(16) ‖ callGasLimit(16)].
    const callGasLimit = BigInt(slice(op.accountGasLimits as Hex, 16, 32))
    expect(callGasLimit).toBe(500_000n)
  })

  it("adopts ONLY the sponsored fields — bundles our op fields under the server's gas + paymaster", async () => {
    const { deps, accountService } = makeDeps()
    await runOxideRegistration(deps)
    const bundled = accountService.bundle.mock.calls[0][0] as { userOp: UserOpJson }
    // Our local callData/sender/nonce/initCode survive; the four sponsored fields are the server's.
    expect(bundled.userOp.sender).toBe(OXIDE_ACCOUNT)
    expect(bundled.userOp.accountGasLimits).toBe(SPONSORED.accountGasLimits)
    expect(bundled.userOp.preVerificationGas).toBe(SPONSORED.preVerificationGas)
    expect(bundled.userOp.gasFees).toBe(SPONSORED.gasFees)
    expect(bundled.userOp.paymasterAndData).toBe(SPONSORED.paymasterAndData)
  })

  it("persists the stealth scalar before the gas-burning bundle", async () => {
    const persistStealthScalar = vi.fn(async () => {})
    const { deps } = makeDeps()
    await runOxideRegistration({ ...deps, persistStealthScalar })
    expect(persistStealthScalar).toHaveBeenCalledWith(deriveStealthKey(SECRET).scalar)
  })

  it("reports stages in pipeline order through onStage", async () => {
    const onStage = vi.fn()
    const { deps } = makeDeps()
    await runOxideRegistration({ ...deps, onStage })
    expect(onStage.mock.calls.map(([stage]) => stage)).toEqual([
      "claim",
      "sponsor",
      "bundle",
      "receipt",
      "verify",
    ])
  })
})

describe("runOxideRegistration — no r1 key (k1-only, 2-call batch: userSignup + setData)", () => {
  it("composes [userSignup, setData], skipping addAuthKey and the auth-key post-check", async () => {
    const { deps, accountService, l1 } = makeDeps()
    const result = await runOxideRegistration({ ...deps, r1Key: undefined })
    expect(result.status).toBe("registered")

    const nameHash = composeWireNameHash("alice", "oxidestaging.eth")
    const stealth = deriveStealthKey(SECRET)
    const expectedCallData = encodeExecuteBatch([
      {
        target: REGISTRY,
        value: 0n,
        data: encodeUserSignup(
          {
            nameHash,
            l2Address: L2_ADDRESS,
            rollupVersion: 3n,
            stealthPublicKey: stealth.publicKey,
            resolver: RESOLVER,
          },
          { nonce: 1n, deadline: 999n, signature: DOMAIN_SIG },
        ),
      },
      expectedSetDataCall(SECRET, OXIDE_ACCOUNT),
    ])
    expect(accountService.sponsor).toHaveBeenCalledWith({
      keyId: "k1",
      userOp: expect.objectContaining({ callData: expectedCallData }),
    })
    expect(l1.getAuthKeys).not.toHaveBeenCalled()
  })
})

describe("waitForUserOpReceipt", () => {
  it("polls until the receipt appears", async () => {
    const receipt = vi
      .fn()
      .mockResolvedValueOnce({ receipt: null })
      .mockResolvedValueOnce({ receipt: null })
      .mockResolvedValue({ receipt: RECEIPT })
    const out = await waitForUserOpReceipt({ receipt }, USER_OP_HASH, async () => {})
    expect(out).toEqual(RECEIPT)
    expect(receipt).toHaveBeenCalledTimes(3)
  })

  it("throws once the timeout elapses with no receipt", async () => {
    const receipt = vi.fn().mockResolvedValue({ receipt: null })
    await expect(
      waitForUserOpReceipt({ receipt }, USER_OP_HASH, async () => {}, 0),
    ).rejects.toThrow(/not included within/)
  })
})

describe("runOxideRegistration — resume + contention", () => {
  it("short-circuits to registered when the name already resolves to our account", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.readUserAddress.mockReset().mockResolvedValue(OXIDE_ACCOUNT)
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({
      status: "registered",
      name: "alice.oxidestaging.eth",
      oxideAccount: OXIDE_ACCOUNT,
    })
    expect(accountService.signDomain).not.toHaveBeenCalled()
    expect(accountService.sponsor).not.toHaveBeenCalled()
  })

  it("returns taken when a different account already holds the name", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.readUserAddress.mockReset().mockResolvedValue(OTHER_ACCOUNT)
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({ status: "taken" })
    expect(accountService.signDomain).not.toHaveBeenCalled()
  })
})

describe("runOxideRegistration — failure mapping", () => {
  it("maps a sponsor 409 to taken when a different account already holds the name on-chain", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValueOnce(zeroAddress).mockResolvedValue(OTHER_ACCOUNT)
    accountService.sponsor.mockRejectedValueOnce(
      new AccountServiceError(409, "name already registered"),
    )
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({ status: "taken" })
    expect(accountService.bundle).not.toHaveBeenCalled()
  })

  it("treats a sponsor 409 as registered when our own account already landed on-chain", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValueOnce(zeroAddress).mockResolvedValue(OXIDE_ACCOUNT)
    accountService.sponsor.mockRejectedValueOnce(
      new AccountServiceError(409, "name already registered"),
    )
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({
      status: "registered",
      name: "alice.oxidestaging.eth",
      oxideAccount: OXIDE_ACCOUNT,
      claim: { signature: DOMAIN_SIG, nonce: "1", deadline: "999" },
    })
    expect(accountService.bundle).not.toHaveBeenCalled()
  })

  it("re-throws a sponsor 409 as transient when the name is still unclaimed on-chain", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.readUserAddress.mockReset().mockResolvedValue(zeroAddress)
    accountService.sponsor.mockRejectedValueOnce(
      new AccountServiceError(409, "sponsorship refused"),
    )
    await expect(runOxideRegistration(deps)).rejects.toBeInstanceOf(AccountServiceError)
    expect(accountService.bundle).not.toHaveBeenCalled()
  })

  it("propagates a bundle failure (onboarding not marked complete)", async () => {
    const { deps, accountService } = makeDeps()
    accountService.bundle.mockRejectedValueOnce(
      new AccountServiceError(502, "bundling failed (op validation rejected)"),
    )
    await expect(runOxideRegistration(deps)).rejects.toBeInstanceOf(AccountServiceError)
  })

  it("throws when the receipt reports the op reverted on-chain", async () => {
    const { deps, accountService } = makeDeps()
    accountService.receipt.mockResolvedValue({ receipt: { ...RECEIPT, success: false } })
    await expect(runOxideRegistration(deps)).rejects.toThrow(/reverted on-chain/)
  })

  it("throws if the Registry does not resolve to our account after bundling", async () => {
    const { deps, l1 } = makeDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValueOnce(zeroAddress).mockResolvedValue(OTHER_ACCOUNT)
    await expect(runOxideRegistration(deps)).rejects.toThrow(/Registry resolves/)
  })

  it("polls the post-verify read and registers once a lagging reader catches up", async () => {
    const { deps, l1 } = makeDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress
      .mockResolvedValueOnce(zeroAddress) // pre-check: not yet registered
      .mockResolvedValueOnce(zeroAddress) // post-verify attempt 0: RPC still lagging the block
      .mockResolvedValue(OXIDE_ACCOUNT) // attempt 1: caught up
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({
      status: "registered",
      name: "alice.oxidestaging.eth",
      oxideAccount: OXIDE_ACCOUNT,
      claim: { signature: DOMAIN_SIG, nonce: "1", deadline: "999" },
    })
  })
})
