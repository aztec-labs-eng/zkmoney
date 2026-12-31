import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { getAddress, type Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  chainEpochDay,
  deriveSelfSipaSecret,
  epochDay,
  readDepositSIPAImplementation,
  fetchSipaEvents,
  OxideSipaIntent,
  selfSipaNonce,
  sipaFactoryOf,
  SipaSelfResolver,
  type ObsidionWallet,
} from "@obsidion/sdk"
import {
  deriveSelfSipaKey,
  findOwnSlot,
  findSlot,
  loadRecords,
  RESOLVER_SLOTS,
  resolverCandidateFields,
  resolverSearchSpan,
  searchResolverNonces,
  type ResolverCandidate,
  type ResolverDeployments,
  selfDeployment,
  selfSipaResolverKeys,
  type SipaDeposit,
  type SipaDepositFields,
  type SipaDeposits,
  type Service,
  pinnedToken,
  windowKeys,
  type SipaDiscovery,
  type SipaKeys,
  l1PublicClient,
  requireTupleField,
  sipaOriginOf,
  type Page,
} from "@obsidion/front-core/headless"
import type { DepositAddress } from "../../sipa/depositTarget"
import type { DepositStage } from "../../deposit/depositStart"

/**
 * The next slot of `day` for `user`: past `floor`, what the chain shows broadcast, and past every
 * slot this device recorded, so a slot is never handed out twice.
 */
export function nextSipaSlot(
  records: readonly SipaDeposit[],
  user: string,
  day: number,
  floor: number,
): number {
  const top = selfSipaNonce(0)
  return records.reduce(
    (next, r) =>
      r.slot?.day === day && r.recipientL2Address.toLowerCase() === user.toLowerCase()
        ? Math.max(next, top - r.slot.nonce + 1)
        : next,
    floor,
  )
}

/** How many of today's slots are already broadcast: slot k is used when its salt is among `salts`. */
export function slotFloor(salts: ReadonlySet<string>, selfSipaKey: Fr, day: number): number {
  let used = 0
  while (salts.has(deriveSelfSipaSecret(selfSipaKey, day, selfSipaNonce(used)).toString())) used++
  return used
}

/** What a derivation reads of the page: its config, its chain and its clock. */
export type SipaPage = Pick<Page, "config" | "chain" | "now">

/**
 * Everything the address depends on: the salt hashed from this wallet's self-SIPA key, and the
 * Registry's CREATE2 prediction over the resulting recipient hash. Deterministic in `(day, nonce)`,
 * so the broadcast re-derives it rather than threading state through.
 */
export async function deriveSipa(
  page: SipaPage,
  wallet: ObsidionWallet,
  tuple: OxideEnvTuple,
  keys: SipaKeys,
  day: number,
  nonce: number,
) {
  const { config } = page
  const selfResolver = new SipaSelfResolver(selfSipaResolverKeys(keys.msk))
  const user = keys.recipient
  const sipaFactory = sipaFactoryOf(tuple, OxideSipaIntent.Deposit)
  const {
    sipaAddress: address,
    sipaArgs,
    intent,
    resolution,
  } = await selfResolver.resolveAddress({
    protocol: tuple.sipaRecoveryProtocol ?? "legacy-eoa",
    user,
    recoveryAccount: keys.recoveryAccount,
    day,
    nonce,
    publicClient: l1PublicClient(config),
    generation: tuple,
    rollupVersion: BigInt(requireTupleField(tuple, "rollupVersion")),
  })
  const meta = await pinnedToken(page, tuple)
  const fields: SipaDepositFields = {
    sipaAddress: address,
    phase: "resolved",
    origin: sipaOriginOf(sipaFactory, sipaArgs, {
      recoveryAccount: resolution.recoveryAccount.toString() as Address,
      accountFactory: requireTupleField(tuple, "accountFactory") as Address,
      forwardingTable: requireTupleField(tuple, "forwardingTable") as Address,
    }),
    recipientL2Address: user.toString(),
    messageSecret: resolution.messageSecret.toString(),
    recipientHash: resolution.recipientHash.toString(),
    recoveryAddress: "",
    l1ChainId: config.l1ChainId,
    networkId: wallet.networkId,
    tokenAddress: meta.address,
    amountAtomic: "0",
    tokenSymbol: meta.symbol,
    startTime: page.now(),
  }
  return { address, fields, resolution, user, intent, sipaArgs }
}

export interface SipaAddressesDeps {
  page: SipaPage
  store: SipaDeposits
  wallet: Service<ObsidionWallet>
  keys: Service<SipaKeys>
  discovery: () => Service<SipaDiscovery>
  /** The sets the resolver hands out this account's addresses on. */
  deployments: ResolverDeployments
  /** Runs the broadcasts task now: something it owes changed. */
  wakeBroadcasts(): void
}

export function createSipaAddresses(deps: SipaAddressesDeps) {
  const { store } = deps
  /** Derivations run one at a time: each reads the slots the one before it saved. */
  let deriving: Promise<unknown> = Promise.resolve()

  const eventSalts = async (wallet: ObsidionWallet, tuple: OxideEnvTuple, keys: SipaKeys) => {
    await deps.discovery().ready()
    const events = await fetchSipaEvents(
      wallet,
      AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2Token")),
      keys.recipient,
    )
    return new Set(events.map((event) => event.sharedSecretSalt.toString()))
  }
  const nextNonce = async (
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    keys: SipaKeys,
    day: number,
  ) => {
    const salts = await eventSalts(wallet, tuple, keys)
    const used = slotFloor(salts, deriveSelfSipaKey(keys.msk), day)
    console.debug(`[sipaAddresses] slot floor ${used} from ${salts.size} events`)
    const records = await loadRecords(store.view)
    return selfSipaNonce(nextSipaSlot(records, keys.recipient.toString(), day, used))
  }

  /**
   * Derives the account's next address, or the one at `shown`, and saves it with its slot before
   * it is handed out: from then on its slot is never derived for another address.
   */
  const deriveSlot = (
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    keys: SipaKeys,
    shown?: { day: number; nonce: number },
  ): Promise<{ address: Address; day: number }> => {
    const run = deriving.then(async () => {
      const day = shown?.day ?? (await chainEpochDay(wallet))
      const nonce = shown?.nonce ?? (await nextNonce(wallet, tuple, keys, day))
      const { address, fields } = await deriveSipa(deps.page, wallet, tuple, keys, day, nonce)
      await store.apply(address, { type: "derived", fields: { ...fields, slot: { day, nonce } } })
      return { address: getAddress(address), day }
    })
    // The next derivation waits for this one to settle; its caller gets the outcome.
    deriving = Promise.allSettled([run])
    return run
  }

  /** Records a resolver address `found` for this account, with its broadcast owed. */
  const recordResolverAddress = async (
    wallet: ObsidionWallet,
    keys: SipaKeys,
    found: ResolverCandidate,
  ) => {
    const at = deps.page.now()
    const context = {
      recipient: keys.recipient,
      l1ChainId: deps.page.config.l1ChainId,
      networkId: wallet.networkId,
      now: at,
    }
    const address = found.sipaAddress
    await store.applyAll([
      [address, { type: "discovered", fields: resolverCandidateFields(found, context) }],
      [
        address,
        {
          type: "broadcastOwed",
          address,
          owed: { kind: "deposit", source: { type: "slot" } },
          at,
        },
      ],
    ])
    deps.wakeBroadcasts()
  }

  return {
    async depositAddress(
      tag: string,
      opts?: { onStage?: (stage: DepositStage) => void; signal?: AbortSignal },
    ): Promise<DepositAddress> {
      const tuple = await deps.page.chain.oxideTuple.read()
      const name = tuple.ensDomain ? `${tag}.${tuple.ensDomain}` : tag
      const [wallet, keys] = await Promise.all([
        deps.wallet.ready(opts?.signal),
        deps.keys.ready(opts?.signal),
      ])
      opts?.onStage?.("resolving")
      const { address } = await deriveSlot(wallet, tuple, keys)
      return { address, name }
    },
    /**
     * Records `sipa` with its slot when it is one of this account's own addresses, or with its owed
     * broadcast when the resolver handed it out on any of its sets, searched offline from the
     * deployment's first day: Settings recovery's search. False when neither.
     */
    async recordShown(sipa: Address): Promise<boolean> {
      const [wallet, keys] = await Promise.all([deps.wallet.ready(), deps.keys.ready()])
      const tuple = await deps.page.chain.oxideTuple.read()
      const implementation = await readDepositSIPAImplementation(
        l1PublicClient(deps.page.config),
        tuple,
      )
      const deployment = selfDeployment(tuple, implementation, keys.recoveryAccount, [])
      if (!deployment) return false
      const [records, salts] = await Promise.all([
        loadRecords(store.view),
        eventSalts(wallet, tuple, keys),
      ])
      const firstDay = epochDay(Math.floor(Date.parse(tuple.deployedAt) / 1000))
      const today = await chainEpochDay(wallet)
      const found = await findOwnSlot(
        windowKeys(keys),
        deployment,
        sipa,
        records,
        salts,
        firstDay,
        today,
      )
      if (found) {
        await deriveSlot(wallet, tuple, keys, found)
        return true
      }
      const paid = await findSlot(
        RESOLVER_SLOTS,
        windowKeys(keys),
        await deps.deployments(keys).read(),
        sipa,
        records,
        salts,
        firstDay,
        today,
      )
      if (!paid) return false
      await recordResolverAddress(wallet, keys, paid)
      return true
    },
    /**
     * Records `sipa` with its owed broadcast when the resolver handed it out on one of its sets: one
     * band of Settings recovery's search, over every day since the deployment's first and the daily
     * nonces from `from`. It starts past the per-day bound, whose nonces `recordShown` reads. Returns
     * where the next band starts while `sipa` is unfound and nonces remain, else undefined.
     */
    async searchResolverShown(sipa: Address, from: number): Promise<number | undefined> {
      const [wallet, keys] = await Promise.all([deps.wallet.ready(), deps.keys.ready()])
      const tuple = await deps.page.chain.oxideTuple.read()
      const firstDay = epochDay(Math.floor(Date.parse(tuple.deployedAt) / 1000))
      const today = await chainEpochDay(wallet)
      const spans = (await deps.deployments(keys).read()).map((deployment) =>
        resolverSearchSpan(windowKeys(keys), deployment, sipa, firstDay, today),
      )
      const found = await searchResolverNonces(spans, Math.max(from, RESOLVER_SLOTS.perDay))
      if (!found || "next" in found) return found?.next
      await recordResolverAddress(wallet, keys, found.record)
      return undefined
    },
    /** A request link's address. Null while the wallet or its keys are not ready: it never waits. */
    async requestAddress(): Promise<{ address: Address; day: number } | null> {
      const wallet = deps.wallet.get()
      const keys = deps.keys.get()
      if (wallet.status !== "ready" || keys.status !== "ready") return null
      return deriveSlot(wallet.value, await deps.page.chain.oxideTuple.read(), keys.value)
    },
  }
}

export type SipaAddresses = ReturnType<typeof createSipaAddresses>
