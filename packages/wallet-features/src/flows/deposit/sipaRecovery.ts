import {
  erc20Abi,
  isAddress,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem"
import {
  bestEffort,
  createRegistrationSipaDeriver,
  depositAmounts,
  deriveStealthKey,
  deriveBootstrapKey,
  createOxideL1Reader,
  signAccountDigest,
  runSipaRecovery,
  sipaDeployArgCandidates,
  type RegistrationRecovery,
  type SipaDeposit,
  type SipaDeposits,
  type SipaRecoverCandidate,
  type SipaRecoveryDeps,
  isNativeEth,
  NATIVE_ETH,
  type SipaFundingToken,
  type DepositTokenFacts,
  type Page,
  type KeyedSession,
  type RegistrationConfig,
  type RegistrationSeedStores,
  type Session,
  type L1ExitChannel,
  type L1ExitStage,
  oxideAccountPasskey,
  requireTupleField,
  recoveryProbeTokens,
  emptiedError,
  readSipaDeployed,
  predictSipaCandidate,
  registrationRecordForSipa,
} from "@obsidion/front-core/headless"
import {
  predictAccountAddress,
  encodeAccountInitCode,
  detectHistoricDeployments,
  OxideSipaIntent,
  readDepositSIPAImplementation,
  sipaFactoryOf,
} from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { WalletError } from "@obsidion/core/errors"
import { fmt } from "../../fmt"
import copy from "../../deposit/recovery/sipaRecovery.copy"

export interface RecoveryDeps {
  channel: L1ExitChannel
  chainId: number
  tokens: [SipaFundingToken, ...SipaFundingToken[]]
  readBalance: (sipa: Address, token: Address) => Promise<bigint>
  readEthBalance: (sipa: Address) => Promise<bigint>
  readReceipt: (hash: Hex) => Promise<TransactionReceipt>
  deployment: SipaRecoveryDeps["deployment"]
  store: Pick<SipaDeposits, "apply">
  refunds: Pick<RegistrationRecovery, "confirmed">
  stealthKey: () => Promise<SipaRecoveryDeps["stealthKey"]>
  signAccount?: SipaRecoveryDeps["signAccount"]
  accountInitCode?: Hex
  stranded?: SipaFundingToken
  run?: typeof runSipaRecovery
}

export async function recoverSipaDeposit(record: SipaDeposit, deps: RecoveryDeps): Promise<Hex> {
  if (!record.messageSecret) throw new WalletError("recovery.detailsPending")
  const same = (a: string, b: string) =>
    a.toLowerCase() === b.toLowerCase() || (isNativeEth(a) && isNativeEth(b))
  const named = record.tokenAddress
  const erc20s: SipaFundingToken[] = []
  const addToken = (t: SipaFundingToken) => {
    if (!isNativeEth(t.address) && !erc20s.some((e) => same(e.address, t.address))) erc20s.push(t)
  }
  deps.tokens.forEach(addToken)
  if (named)
    addToken({
      address: named,
      symbol: record.tokenSymbol ?? "",
      decimals: record.tokenDecimals ?? deps.tokens[0].decimals,
    })
  const stranded = deps.stranded
  if (stranded) addToken(stranded)
  const account = !!record.origin && record.origin.protocol !== "legacy-eoa"
  if (stranded && isNativeEth(stranded.address) && !account)
    throw new WalletError("recovery.ethUnsupported")
  const listed = account ? [...erc20s, NATIVE_ETH] : erc20s
  const balances = await Promise.all(
    listed.map((t) =>
      isNativeEth(t.address)
        ? deps.readEthBalance(record.sipaAddress)
        : deps.readBalance(record.sipaAddress, t.address),
    ),
  )
  const held = listed.filter((_, i) => balances[i]! > 0n)
  if (stranded && !held.some((t) => same(t.address, stranded.address))) {
    throw new WalletError("recovery.strandedEmpty", undefined, {
      data: { symbol: stranded.symbol },
    })
  }
  const token = held.find((t) => named && same(t.address, named)) ?? held[0]
  if (!token) {
    if (isNativeEth(named))
      throw new WalletError(account ? "recovery.noEth" : "recovery.ethUnsupported")
    throw emptiedError(!!named)
  }
  const moved =
    named && same(token.address, named)
      ? record
      : {
          ...record,
          tokenAddress: token.address,
          tokenSymbol: token.symbol,
          tokenDecimals: token.decimals,
        }
  const others = held.filter((t) => t !== token).map((t) => t.address)
  let kept = false
  const store: RecoveryDeps["store"] = stranded
    ? {
        async apply(sipa, event) {
          const unsettled = event.type === "recoverySent" ? { ...event, ifUnsettled: true } : event
          const next = await deps.store.apply(sipa, unsettled)
          kept ||= !next
          return next
        },
      }
    : deps.store
  const hash = await runRecovery(moved, [token.address, ...others], { ...deps, store })
  if (kept) return hash
  const refunded = (held.find((t) => !isNativeEth(t.address)) ?? token).address
  await bestEffort(
    "unknown",
    deps.refunds.confirmed(record.sipaAddress, refunded, hash, deps.readReceipt),
  )
  return hash
}

async function runRecovery(
  record: SipaDeposit,
  tokens: [Address, ...Address[]],
  deps: RecoveryDeps,
) {
  return await (deps.run ?? runSipaRecovery)({
    record,
    stealthKey: await deps.stealthKey(),
    signAccount: deps.signAccount,
    accountInitCode: deps.accountInitCode,
    target: deps.channel.target,
    tokens,
    chainId: deps.chainId,
    deployment: deps.deployment,
    sendTransaction: deps.channel.sendTransaction,
    waitForReceipt: deps.channel.waitForReceipt,
    store: deps.store,
  })
}

async function stealthKeyOf(session: RecoverySession): Promise<SipaRecoveryDeps["stealthKey"]> {
  const msk = await session.auth.getSecretKey()
  if (!msk) throw new WalletError("account.unlockWithPasskey")
  return deriveStealthKey(msk)
}

export type RecoverySession = Pick<Session, "sipaDeposits" | "registrations"> &
  KeyedSession & {
    auth: Pick<RegistrationSeedStores["auth"], "getSecretKey">
    registrationRecovery: Pick<RegistrationRecovery, "confirmed">
    page: Page & DepositTokenFacts & { config: Pick<RegistrationConfig, "sourceRollupNodes"> }
  }

export interface RecoverySteps {
  run: typeof runSipaRecovery
  registrationDeriver: typeof createRegistrationSipaDeriver
}

const FRONT_CORE_STEPS: RecoverySteps = {
  run: runSipaRecovery,
  registrationDeriver: createRegistrationSipaDeriver,
}

export interface RecoverDepositOptions {
  session: RecoverySession
  destination?: Address
  from?: Hex
  onHelperOpened?: (submitUrl: string) => void
  onStage?: (stage: L1ExitStage) => void
  stranded?: RecoveryDeps["stranded"]
}

export async function recoverDeposit(
  record: SipaDeposit,
  opts: RecoverDepositOptions,
  steps: RecoverySteps = FRONT_CORE_STEPS,
): Promise<Hex> {
  const { config, chain, platform } = opts.session.page
  if (record.l1ChainId !== config.l1ChainId) throw new WalletError("recovery.wrongChain")
  const publicClient = chain.l1Client()
  const tuple = await chain.oxideTuple.read()
  const token = requireTupleField(tuple, "token") as Address

  let channel: L1ExitChannel
  if (platform.l1.viaHelperPage()) {
    const destination = opts.destination
    if (!destination || !isAddress(destination)) {
      throw new WalletError("recovery.destinationMissing")
    }
    channel = platform.l1.helperPageChannel({
      destination,
      chainId: config.l1ChainId,
      publicClient,
      display: {
        title: copy.helper.title,
        lines: [
          [
            copy.helper.amount,
            opts.stranded
              ? fmt(copy.helper.strandedAmount, { symbol: opts.stranded.symbol })
              : fmt(copy.helper.depositAmount, {
                  amount: depositAmounts(record).grossDisplay,
                  symbol: record.tokenSymbol,
                }),
          ],
          [copy.helper.depositAddress, record.sipaAddress],
          [copy.helper.recoveredTo, destination],
        ],
      },
      onHelperOpened: opts.onHelperOpened,
      onStage: opts.onStage,
    })
  } else {
    channel = await platform.l1.walletChannel({ from: opts.from, onStage: opts.onStage })
  }

  const keys = await opts.session.auth.sessionKeys()
  if (!keys) throw new WalletError("recovery.locked")
  const bootstrap = deriveBootstrapKey(keys.secretKey)
  const passkey = await oxideAccountPasskey(keys.authProvider)
  const reader = createOxideL1Reader(publicClient)
  let accountInitCode: Hex | undefined
  const origin = record.origin
  if (origin && origin.protocol !== "legacy-eoa") {
    const predicted = await predictAccountAddress(
      publicClient,
      origin.accountFactory,
      bootstrap.address,
    )
    if (predicted.toLowerCase() !== origin.recoveryAccount.toLowerCase())
      throw new WalletError("recovery.keysMismatch")
    const code = await reader.getCode(predicted)
    if (!code || code === "0x")
      accountInitCode = encodeAccountInitCode(origin.accountFactory, bootstrap.address)
  }

  return await recoverSipaDeposit(record, {
    channel,
    chainId: config.l1ChainId,
    tokens: await recoveryProbeTokens(opts.session.page, token),
    readBalance: (sipa, token) =>
      publicClient.readContract({
        address: token,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [sipa],
      }),
    readEthBalance: (address) => publicClient.getBalance({ address }),
    readReceipt: (hash) => publicClient.getTransactionReceipt({ hash }),
    deployment: await recoveryDeployment(opts.session, publicClient, record, tuple, steps),
    store: opts.session.sipaDeposits,
    refunds: opts.session.registrationRecovery,
    stealthKey: () => stealthKeyOf(opts.session),
    accountInitCode,
    stranded: opts.stranded,
    signAccount: (account, hash) =>
      signAccountDigest({ account, hash, chainId: config.l1ChainId, bootstrap, reader, passkey }),
    run: steps.run,
  })
}

async function recoveryDeployment(
  session: RecoverySession,
  publicClient: PublicClient,
  record: SipaDeposit,
  tuple: OxideEnvTuple,
  steps: RecoverySteps,
): Promise<SipaRecoveryDeps["deployment"]> {
  const readDeployed = (sipa: Address) => readSipaDeployed(publicClient, sipa)
  const predict: SipaRecoveryDeps["deployment"]["predict"] = (candidate) =>
    predictSipaCandidate(publicClient, candidate)
  const origin = record.origin
  const major =
    origin?.protocol === "account" && record.networkId
      ? await bestEffort(
          "unknown",
          session.page.chain.nodeGenerations.retiredMajor(record.networkId),
        )
      : undefined
  if (origin?.protocol === "account" && major) {
    const generation = await session.page.platform.generations.load(major)
    const deployCall = generation.encodeSipaDeploy(origin) as Hex
    return {
      readDeployed,
      candidates: [{ protocol: "account", sipaFactory: origin.sipaFactory, deployCall }],
      predict,
    }
  }
  const deployments: Parameters<typeof sipaDeployArgCandidates>[1] = []
  if (!record.origin) {
    const { config } = session.page
    const { historic } = await detectHistoricDeployments({
      ...config.oxideProfile,
      network: config.network,
      publicClient,
      sourcePortals: new Set(config.sourceRollupNodes?.keys()),
    })
    for (const candidate of [tuple, ...historic]) {
      if (
        candidate.sipaRecoveryProtocol === "account" ||
        !candidate.sipaFactory ||
        !/^\d+$/.test(candidate.rollupVersion ?? "")
      )
        continue
      const implementation =
        (candidate.depositSIPAImplementation as Address | undefined) ??
        (await bestEffort("unknown", readDepositSIPAImplementation(publicClient, candidate)))
      if (implementation)
        deployments.push({
          sipaFactory: candidate.sipaFactory as Address,
          rollupVersion: BigInt(candidate.rollupVersion),
          implementation,
        })
    }
  }
  const registration =
    record.origin || (await readSipaDeployed(publicClient, record.sipaAddress))
      ? null
      : await registrationCandidate(session, record, steps.registrationDeriver)
  return {
    readDeployed,
    candidates: [
      ...sipaDeployArgCandidates(record, deployments),
      ...(registration ? [registration] : []),
    ],
    predict,
  }
}

async function registrationCandidate(
  session: RecoverySession,
  record: SipaDeposit,
  registrationDeriver: RecoverySteps["registrationDeriver"],
): Promise<SipaRecoverCandidate | null> {
  const pending = registrationRecordForSipa(session.registrations, record.sipaAddress)
  if (!pending || pending.fee === undefined) return null
  const msk = await session.auth.getSecretKey()
  if (!msk) throw new WalletError("account.unlockWithPasskey")
  const { tuple, env, publicClient } = await session.page.chain.oxideEnv.read()
  const derive = registrationDeriver({
    publicClient,
    env,
    tuple,
  })
  const derivation = await derive({
    owner: pending.account as Address,
    nameHash: pending.nameHash,
    l2Address: pending.l2Address,
    fee: BigInt(pending.fee),
    masterSecret: msk,
  })
  return {
    protocol: "account",
    sipaFactory: sipaFactoryOf(tuple, OxideSipaIntent.Registration),
    args: derivation.sipaArgs,
  }
}
