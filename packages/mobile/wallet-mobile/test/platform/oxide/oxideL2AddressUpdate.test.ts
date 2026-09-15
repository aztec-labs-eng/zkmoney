import { describe, expect, it, vi } from "vitest"
import {
  type Address,
  type Hex,
  decodeAbiParameters,
  decodeFunctionData,
  parseAbiParameters,
} from "viem"
import { OxideAccountAbi, AccountMetadataRegistryAbi } from "@oxide/l1-contracts"
import {
  runOxideL2AddressUpdate,
  type OxideL2AddressUpdateDeps,
} from "@/platform/oxide/oxideL2AddressUpdate"

const METADATA_REGISTRY = `0x${"12".repeat(20)}` as Address
const ENTRY_POINT = `0x${"ee".repeat(20)}` as Address
const OXIDE_ACCOUNT = `0x${"a1".repeat(20)}` as Address
const L2_ADDRESS = `0x${"77".repeat(32)}` as Hex
const ROLLUP_VERSION = 1_095_927_382n
const HASH = `0x${"ab".repeat(32)}` as Hex
const REMOTE_HASH = `0x${"cd".repeat(32)}` as Hex
const SIG = `0x${"e5".repeat(65)}` as Hex

// The op fields the sponsorship fixes; the flow adopts all four verbatim.
const SPONSORED = {
  accountGasLimits: `0x${"06".repeat(32)}` as Hex,
  preVerificationGas: "50000",
  gasFees: `0x${"07".repeat(32)}` as Hex,
  paymasterAndData: `0x${"dd".repeat(52)}` as Hex,
  validUntil: "0",
  validAfter: "0",
}
const RECEIPT = { txHash: `0x${"cc".repeat(32)}` as Hex, success: true }

/** The account's AccountMetadataRegistry record, as the shared L1 reader returns it. */
const userRecord = (l2Address: Hex, rollupVersion: bigint) => ({
  l2Address,
  rollupVersion,
  publicKey: { x: 1n, y: 2n },
  resolverOperator: `0x${"0f".repeat(20)}` as Address,
})

function makeDeps(over: Partial<OxideL2AddressUpdateDeps> = {}) {
  const sponsor = vi.fn(async () => SPONSORED)
  const bundle = vi.fn(async () => ({ userOpHash: HASH }))
  const receipt = vi.fn(async () => ({ receipt: RECEIPT }))
  // The account's active-key signer (r1/passkey in prod). Asserts it signs the
  // locally-derived hash, then returns a fixed signature.
  const signUserOpHash = vi.fn(async (_hash: Hex) => SIG)
  const deps: OxideL2AddressUpdateDeps = {
    accountMetadataRegistry: METADATA_REGISTRY,
    entryPoint: ENTRY_POINT,
    oxideAccount: OXIDE_ACCOUNT,
    l2Address: L2_ADDRESS,
    rollupVersion: ROLLUP_VERSION,
    signUserOpHash,
    accountService: {
      sponsor,
      bundle,
      receipt,
    } as unknown as OxideL2AddressUpdateDeps["accountService"],
    attest: { ensureRegisteredKey: vi.fn(async () => "key-1") },
    l1: {
      getAccountNonce: vi.fn(async () => 0n),
      readUserRecord: vi.fn(async () => userRecord(L2_ADDRESS, ROLLUP_VERSION)),
      getUserOpHash: vi.fn(async () => HASH),
    },
    sleep: async () => {},
    ...over,
  }
  return { deps, sponsor, bundle, receipt, signUserOpHash }
}

/** Decode the sponsored op's callData into its inner ERC-7821 calls. */
function innerCalls(callData: Hex) {
  const decoded = decodeFunctionData({ abi: OxideAccountAbi, data: callData })
  const executionData = (decoded.args as [Hex, Hex])[1]
  const [calls] = decodeAbiParameters(
    parseAbiParameters("(address target,uint256 value,bytes data)[]"),
    executionData,
  ) as [readonly { target: Address; value: bigint; data: Hex }[]]
  return calls
}

describe("runOxideL2AddressUpdate", () => {
  it("builds the single updateL2Address call opAllowlist sanctions (U1 cross-check)", async () => {
    const { deps, sponsor } = makeDeps()
    await runOxideL2AddressUpdate(deps)
    const sponsoredCallData = (
      sponsor.mock.calls[0] as unknown as [{ userOp: { callData: Hex } }]
    )[0].userOp.callData
    const calls = innerCalls(sponsoredCallData)
    expect(calls).toHaveLength(1)
    expect(calls[0].target.toLowerCase()).toBe(METADATA_REGISTRY.toLowerCase())
    expect(calls[0].value).toBe(0n)
    const fn = decodeFunctionData({ abi: AccountMetadataRegistryAbi, data: calls[0].data })
    expect(fn.functionName).toBe("updateL2Address")
    // The decoder checksums the address argument; compare on the same footing as the target above.
    const [account, l2, version] = fn.args as [string, string, bigint]
    expect(account.toLowerCase()).toBe(OXIDE_ACCOUNT.toLowerCase())
    expect([l2, version]).toEqual([L2_ADDRESS, ROLLUP_VERSION])
  })

  it("adopts the sponsored fields, signs with the active key, bundles, and confirms the receipt", async () => {
    const { deps, bundle, receipt, signUserOpHash } = makeDeps()
    const result = await runOxideL2AddressUpdate(deps)
    expect(result.oxideAccount).toBe(OXIDE_ACCOUNT)
    expect(signUserOpHash).toHaveBeenCalledWith(HASH)
    expect(bundle).toHaveBeenCalledOnce()
    const bundled = bundle.mock.calls[0][0] as unknown as {
      userOp: { signature: Hex; paymasterAndData: Hex; accountGasLimits: Hex }
      userOpHash: Hex
    }
    expect(bundled.userOpHash).toBe(HASH)
    expect(bundled.userOp.signature).toBe(SIG)
    expect(bundled.userOp.paymasterAndData).toBe(SPONSORED.paymasterAndData)
    expect(bundled.userOp.accountGasLimits).toBe(SPONSORED.accountGasLimits)
    expect(receipt).toHaveBeenCalledWith({ userOpHash: HASH })
  })

  it("throws when the receipt reports the op reverted, after bundling", async () => {
    const { deps, receipt } = makeDeps()
    receipt.mockResolvedValue({ receipt: { ...RECEIPT, success: false } })
    await expect(runOxideL2AddressUpdate(deps)).rejects.toThrow(/reverted on-chain/)
  })

  it("polls the locally signed hash even if the bundler response names a different hash", async () => {
    const { deps, bundle, receipt } = makeDeps()
    bundle.mockResolvedValue({ userOpHash: REMOTE_HASH })
    await runOxideL2AddressUpdate(deps)
    expect(receipt).toHaveBeenCalledWith({ userOpHash: HASH })
    expect(receipt).not.toHaveBeenCalledWith({ userOpHash: REMOTE_HASH })
  })

  it("throws when the post-receipt record read still names a stale address", async () => {
    const { deps } = makeDeps()
    const readUserRecord = deps.l1.readUserRecord as ReturnType<typeof vi.fn>
    readUserRecord.mockResolvedValue(userRecord(`0x${"99".repeat(32)}`, ROLLUP_VERSION - 1n))
    await expect(runOxideL2AddressUpdate(deps)).rejects.toThrow(/registry records l2Address/)
    // The read was retried through its full ~10s budget before failing closed.
    expect(readUserRecord).toHaveBeenCalledTimes(6)
  })

  it("fails closed when the account has no record in the metadata registry", async () => {
    const { deps } = makeDeps()
    ;(deps.l1.readUserRecord as ReturnType<typeof vi.fn>).mockResolvedValue(null)
    await expect(runOxideL2AddressUpdate(deps)).rejects.toThrow(/has no record in/)
  })
})
