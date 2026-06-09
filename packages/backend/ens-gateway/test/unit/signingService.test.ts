import { describe, it, expect } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import { verifyMessage, keccak256, encodePacked } from "viem"
import { SigningService } from "../../src/services/SigningService.js"
import type { GatewayConfig } from "../../src/utils/config.js"

const PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const
const account = privateKeyToAccount(PK)

// Mirror of the web client's depositDigest
// (packages/zk-money-web/src/lib/gatewayClient.ts) — the two MUST agree.
function clientDigest(
  tag: string,
  addr: `0x${string}`,
  token: `0x${string}`,
  chainId: number,
  expires: number,
): `0x${string}` {
  return keccak256(
    encodePacked(
      ["string", "address", "address", "uint256", "uint64"],
      [tag, addr, token, BigInt(chainId), BigInt(expires)],
    ),
  )
}

describe("SigningService.signDepositResponse", () => {
  it("produces a signature the web client's verify accepts (contract parity)", async () => {
    const svc = new SigningService({
      signerPrivateKey: PK,
      resolverAddress: ("0x" + "00".repeat(20)) as `0x${string}`,
    } as GatewayConfig)

    const tag = "alice"
    const addr = "0x2222222222222222222222222222222222222222" as const
    const token = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as const
    const chainId = 11155111
    const expires = 1_900_000_600

    const signature = await svc.signDepositResponse(tag, addr, token, BigInt(chainId), BigInt(expires))

    const ok = await verifyMessage({
      address: account.address,
      message: { raw: clientDigest(tag, addr, token, chainId, expires) },
      signature,
    })
    expect(ok).toBe(true)
  })

  it("does not verify under a different signer", async () => {
    const svc = new SigningService({
      signerPrivateKey: PK,
      resolverAddress: ("0x" + "00".repeat(20)) as `0x${string}`,
    } as GatewayConfig)
    const tag = "alice"
    const addr = "0x2222222222222222222222222222222222222222" as const
    const token = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as const
    const signature = await svc.signDepositResponse(tag, addr, token, 11155111n, 1_900_000_600n)
    const other = privateKeyToAccount(
      "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
    )
    const ok = await verifyMessage({
      address: other.address,
      message: { raw: clientDigest(tag, addr, token, 11155111, 1_900_000_600) },
      signature,
    })
    expect(ok).toBe(false)
  })
})
