// @vitest-environment node
/**
 * The migration spends on a retired deployment, so its sponsor leg must name that deployment. A
 * leg built against the live deployment selects the live ClaimFPC, whose gate reads a registry
 * that holds nothing for the historic account.
 */
import { describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  claimSponsorContext: vi.fn(),
  historicTokenContext: vi.fn(),
  fetchSipaResolverOperators: vi.fn(),
  selectManifestResolverOperator: vi.fn(),
  migrate: vi.fn(),
  migrationDeps: vi.fn(),
}))

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  fetchSipaResolverOperators: h.fetchSipaResolverOperators,
  selectManifestResolverOperator: h.selectManifestResolverOperator,
  resolverSelectionPolicy: () => ({}),
  SipaSelfResolver: class {},
  IntraRollupMigrationService: class {
    constructor(deps: unknown) {
      h.migrationDeps(deps)
    }
    migrate = h.migrate
  },
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  deriveStealthKey: () => ({ scalar: 1n }),
  deriveBootstrapKey: () => ({ address: "0x" + "11".repeat(20) }),
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ network: "sandbox" }),
}))
vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  l1PublicClient: () => ({
    readContract: async () => "0x" + "22".repeat(20),
    getBlockNumber: async () => 1_000n,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({
      timestamp: BigInt(blockNumber) * 12n,
    }),
  }),
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: async () => "0xmsk" }),
}))
vi.mock("../src/features/migration/historicTokenContext", () => ({
  historicTokenContext: h.historicTokenContext,
}))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorContext: h.claimSponsorContext,
}))
vi.mock("../src/features/deposit/sipaGateway", () => ({
  getSipaDepositGateway: () => ({ broadcastResolvedSipa: vi.fn() }),
}))
vi.mock("../src/features/provingGate", () => ({ runUserFlow: (flow: () => unknown) => flow() }))

import { runIntraRollupMigration } from "../src/features/migration/runIntraRollupMigration"
import { RAIL_REGISTERED } from "../src/features/onboarding/rails"

const tuple = (version: string, l2Token: string) => ({
  version,
  l2Token,
  deployedAt: new Date(900 * 12 * 1000).toISOString(),
  portal: `0xportal${version}`,
  accountMetadataRegistry: "0xamr",
  pool: "0xpool",
  sipaFactory: "0xfactory",
  accountFactory: "0x" + "33".repeat(20),
  resolverGatewayUrl: "https://resolver.test",
})
const HISTORIC = tuple("v6", `0x${"01".repeat(32)}`)
const CURRENT = tuple("v7", `0x${"02".repeat(32)}`)

describe("runIntraRollupMigration", () => {
  it("sponsors the burn on the deployment the funds live on", async () => {
    h.historicTokenContext.mockResolvedValue({ tokenService: {}, teeSigner: {} })
    h.fetchSipaResolverOperators.mockResolvedValue([])
    h.selectManifestResolverOperator.mockReturnValue({ resolverPublicKey: "0xpub" })
    h.claimSponsorContext.mockResolvedValue({ fpcAddress: {} })
    h.migrate.mockImplementation(async (args: { sponsor: () => Promise<unknown> }) => {
      await args.sponsor()
      return { ok: true }
    })

    const account = {
      makeSpendMetadataResolver: async () => vi.fn(),
      makeDepositSpendMetadataResolver: async () => vi.fn(),
    }
    await runIntraRollupMigration({
      wallet: { node: {} },
      account,
      contractService: {},
      toTokenService: {},
      historic: HISTORIC,
      current: CURRENT,
    } as never)

    expect(h.migrationDeps).toHaveBeenCalledWith(expect.objectContaining({ from: HISTORIC }))
    expect(h.claimSponsorContext).toHaveBeenCalledWith(expect.anything(), RAIL_REGISTERED, {
      tuple: HISTORIC,
    })
  })
})
