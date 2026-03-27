import type { Address } from "viem"

export interface Enrollment {
  active: boolean
  enrolledAt: bigint
  expiresAt: bigint
  p256PubkeyX: `0x${string}`
  p256PubkeyY: `0x${string}`
  tpkMHash: `0x${string}`
}

type ContractReader = {
  readContract(params: Record<string, unknown>): Promise<unknown>
}

const ENROLLMENT_PORTAL_ABI = [
  {
    name: "enrollments",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "userIdHash", type: "bytes32" }],
    outputs: [
      { name: "active", type: "bool" },
      { name: "enrolledAt", type: "uint64" },
      { name: "expiresAt", type: "uint64" },
      { name: "p256PubkeyX", type: "bytes32" },
      { name: "p256PubkeyY", type: "bytes32" },
      { name: "tpkMHash", type: "bytes32" },
    ],
  },
  {
    name: "isEnrolledUser",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "userIdHash", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    name: "getEnrollment",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "userIdHash", type: "bytes32" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "active", type: "bool" },
          { name: "enrolledAt", type: "uint64" },
          { name: "expiresAt", type: "uint64" },
          { name: "p256PubkeyX", type: "bytes32" },
          { name: "p256PubkeyY", type: "bytes32" },
          { name: "tpkMHash", type: "bytes32" },
        ],
      },
    ],
  },
] as const

export class EnrollmentPortalClient {
  constructor(
    private publicClient: ContractReader,
    private portalAddress: Address,
  ) {}

  async isEnrolled(userIdHash: `0x${string}`): Promise<boolean> {
    const result = await this.publicClient.readContract({
      address: this.portalAddress,
      abi: ENROLLMENT_PORTAL_ABI,
      functionName: "isEnrolledUser",
      args: [userIdHash],
    })
    return result as boolean
  }

  async getEnrollment(userIdHash: `0x${string}`): Promise<Enrollment | null> {
    const result = await this.publicClient.readContract({
      address: this.portalAddress,
      abi: ENROLLMENT_PORTAL_ABI,
      functionName: "getEnrollment",
      args: [userIdHash],
    }) as any

    if (!result.active && result.enrolledAt === 0n) {
      return null
    }

    return {
      active: result.active,
      enrolledAt: result.enrolledAt,
      expiresAt: result.expiresAt,
      p256PubkeyX: result.p256PubkeyX,
      p256PubkeyY: result.p256PubkeyY,
      tpkMHash: result.tpkMHash,
    }
  }
}
