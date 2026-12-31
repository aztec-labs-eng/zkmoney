/**
 * The aztec.js `Wallet` a connected dapp talks to, over the wallet-sdk iframe channel.
 *
 * It forwards public reads and contract registration to the zk.money wallet. It asks the user
 * before anything else: a transaction, a simulation, a private read or private events. A private
 * read also takes a passkey signature over a hash of the whole request. The user can let the dapp
 * repeat a read without asking until it disconnects (`ReadGrants`): on a read's approval, or once
 * for the read scopes its capability manifest names.
 *
 * A transaction takes two approvals. The first lets zk.money simulate the calls with the user's
 * private state (`planDappTx`), which finds every authorization they ask for. The second shows each
 * of those authorizations, decoded, and its Approve signs exactly that list with one passkey prompt
 * (`sendDappTx`). A failure before the second approval reaches the dapp only as a generic error.
 * The send runs as the user's Operation (`runSend`), so it shows in Activity and survives a reload.
 */
import type { ChainInfo } from "@aztec-labs/aztec.js/account"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { waitForTx } from "@aztec-labs/aztec.js/node"
import { TxHash } from "@aztec-labs/aztec.js/tx"
import {
  type Aliased,
  type AppCapabilities,
  CAPABILITY_VERSION,
  type GrantedCapability,
  type Wallet,
  type WalletCapabilities,
} from "@aztec-labs/aztec.js/wallet"
import { type FunctionCall, FunctionType } from "@aztec-labs/stdlib/abi"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { jsonStringify } from "@aztec-labs/foundation/json-rpc"
import {
  type DappTxContext,
  type DescribedAuthorization,
  type DescribedCall,
  describeCall,
  type ObsidionAccount,
  type ObsidionWallet,
  planDappTx,
  sendDappTx,
} from "@obsidion/sdk"
import type { DappSendHooks, DappSent } from "@obsidion/wallet-features/flows/dapp/dappSend"
import {
  type ReadGrants,
  type ReadRequest,
  type ReadScope,
  scopesOf,
  scopesOfCapabilities,
} from "@obsidion/wallet-features/flows/dapp/readGrants"

export type DappRequest =
  | ReadRequest
  /** Read scopes from the dapp's capability manifest, to run without asking until it disconnects. */
  | { kind: "grant"; scopes: ReadScope[] }
  | { kind: "prepare"; calls: DescribedCall[] }
  | {
      kind: "send"
      calls: DescribedCall[]
      authorizations: DescribedAuthorization[]
      token?: string
    }

export interface PendingRequest {
  id: number
  origin: string
  appId: string
  request: DappRequest
  /** `remember`: on a read, the user also lets the dapp repeat it until it disconnects. */
  approve(remember?: boolean): void
  reject(): void
}

/** How the user approved a request. */
export interface Approval {
  remember: boolean
}

/** The open requests, for the screen to show. One listener: the dapp screen. */
export class DappRequests {
  private next = 1
  private pending: PendingRequest[] = []
  private listener: ((pending: PendingRequest[]) => void) | undefined

  subscribe(listener: (pending: PendingRequest[]) => void) {
    this.listener = listener
    listener(this.pending)
    return () => {
      if (this.listener === listener) this.listener = undefined
    }
  }

  ask(origin: string, appId: string, request: DappRequest): Promise<Approval> {
    return new Promise((resolve, reject) => {
      const id = this.next++
      const settle = (approval: Approval | undefined) => {
        if (!this.pending.some((p) => p.id === id)) return
        this.pending = this.pending.filter((p) => p.id !== id)
        this.listener?.(this.pending)
        if (approval) resolve(approval)
        else reject(new Error("The user rejected the request in zk.money"))
      }
      this.pending = [
        ...this.pending,
        {
          id,
          origin,
          appId,
          request,
          approve: (remember = false) => settle({ remember }),
          reject: () => settle(undefined),
        },
      ]
      this.listener?.(this.pending)
    })
  }

  /** Rejects every open request: the connection that made them is gone. */
  rejectAll() {
    for (const p of [...this.pending]) p.reject()
  }
}

export interface DappWalletDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  /** Built when a transaction needs it: the sponsor, the tokens and their co-signers. */
  txContext: () => Promise<DappTxContext>
  /** Runs an approved send as the user's Operation, which is the dapp call's record. */
  runSend: (
    call: { origin: string; calls: { contract: string; functionName?: string }[] },
    send: (hooks: DappSendHooks) => Promise<DappSent>,
  ) => Promise<DappSent>
  requests: DappRequests
  /** The reads this connection may repeat without asking; they end with it. */
  grants: ReadGrants
  /** Activity the screen logs: what the dapp did and what it got. */
  log: (line: string) => void
  /** Aborted when the connection ends: nothing this adapter started may ask or sign after. */
  signal: AbortSignal
  /** The sdk's planner and sender, unless a test passes in-memory fakes. */
  tx?: { plan: typeof planDappTx; send: typeof sendDappTx }
}

/** Separates read-consent signatures from authwits, whose message hashes have another shape. */
const READ_DOMAIN = Fr.fromBufferReduce(Buffer.from("zk.money dapp private read".padEnd(32, " ")))

/**
 * A field that commits to the read as the wallet will run it (method, payload, options), for the
 * passkey to sign with a fresh nonce. The display model is not enough: two reads can look alike.
 */
async function requestDigest(
  origin: string,
  appId: string,
  method: string,
  inputs: unknown,
): Promise<Fr> {
  const text = jsonStringify({ origin, appId, method, inputs })
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return Fr.fromBufferReduce(Buffer.from(digest))
}

export function createDappWallet(origin: string, appId: string, deps: DappWalletDeps): Wallet {
  const { wallet, account, requests, log } = deps
  const tx = deps.tx ?? { plan: planDappTx, send: sendDappTx }
  const user = account.getAddress()

  const live = () => {
    if (deps.signal.aborted) throw new Error("The connection to zk.money ended")
  }
  const ask = async (request: DappRequest) => {
    live()
    const approval = await requests.ask(origin, appId, request)
    live()
    return approval
  }

  /** A passkey signature over the read as it will run: the user's consent to a private read. */
  const passkeyConsent = async (method: string, inputs: unknown) => {
    live()
    const digest = await requestDigest(origin, appId, method, inputs)
    live()
    await account
      .getAuthProvider()
      .createAuthWit(await poseidon2Hash([READ_DOMAIN, digest, Fr.random()]), {
        signal: deps.signal,
      })
  }

  /**
   * A read a grant covers runs at once. Any other takes an approval, then the passkey over exactly
   * the inputs the read will run with and the scope it grants, if the user lets it repeat.
   */
  const askRead = async <T>(
    request: ReadRequest,
    method: string,
    inputs: unknown,
    run: () => Promise<T>,
  ): Promise<T> => {
    live()
    if (deps.grants.covers(request)) {
      log(`${method} under your grant`)
    } else {
      const since = deps.grants.mark()
      const { remember } = await ask(request)
      const grant = remember ? scopesOf(request) : []
      await passkeyConsent(method, { inputs, grant })
      live()
      // A revoke during the approval voids its grant; the read itself was approved and runs.
      if (grant.length > 0 && !deps.grants.add(grant, since)) log(`${method}: grant revoked`)
    }
    live()
    try {
      return await run()
    } finally {
      // Neither a result nor an error goes to a connection that ended meanwhile.
      live()
    }
  }

  const describe = (calls: FunctionCall[]) =>
    Promise.all(calls.map((c) => describeCall(wallet, c.to, c.selector, c.args)))

  const sendFromDapp = async (exec: ExecutionPayload, opts: { wait?: unknown }) => {
    // 1. Consent to simulate with the user's private state.
    await ask({ kind: "prepare", calls: await describe(exec.calls) })
    const ctx = await deps.txContext()
    let plan
    try {
      plan = await tx.plan(ctx, exec)
    } catch (err) {
      // The details stay here: a simulation error can tell the dapp about private state.
      console.error("[dapp] planning failed", err instanceof Error ? err.stack : String(err))
      log(`could not prepare: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`)
      // One message for every planning failure: even a refusal's reason comes from the simulation.
      throw new Error("zk.money could not prepare this transaction")
    }
    // 2. Approval of exactly what the passkey will sign.
    await ask({
      kind: "send",
      calls: plan.calls,
      authorizations: plan.authorizations,
      token: plan.spends?.address.toString(),
    })
    log(`sending ${plan.calls.map((c) => c.functionName ?? c.selector).join(", ")}`)
    const noWait = opts.wait === "NO_WAIT"
    live()
    const calls = plan.calls.map((c) => ({ contract: c.contract, functionName: c.functionName }))
    const { txHash, settled } = await deps.runSend({ origin, calls }, async (hooks) => {
      const sent = await tx.send(ctx, exec, plan, { noWait, signal: deps.signal, ...hooks })
      log(`sent ${sent.txHash.slice(0, 12)}…${sent.token ? " (ox token notes co-signed)" : ""}`)
      return { txHash: sent.txHash, settled: !noWait }
    })
    const hash = TxHash.fromString(txHash)
    const empty = { offchainEffects: [], offchainMessages: [] }
    if (noWait) return { txHash: hash, ...empty }
    // The dapp asked to wait. A send that may still land waits for the chain as aztec.js does, and
    // a dropped or reverted one fails here, so the dapp never takes a pending receipt for a result.
    const receipt = settled
      ? await wallet.node.getTxReceipt(hash)
      : await waitForTx(wallet.node, hash)
    live()
    return { receipt, ...empty }
  }

  const dapp: Partial<Wallet> = {
    getChainInfo: () => wallet.getChainInfo(),
    getContractMetadata: (address) => wallet.getContractMetadata(address),
    getContractClassMetadata: (id) => wallet.getContractClassMetadata(id),
    registerSender: async (address) => {
      log(`registered sender ${address.toString().slice(0, 10)}…`)
      return wallet.registerSender(address)
    },
    getAddressBook: () => Promise.resolve([]),
    getAccounts: (): Promise<Aliased<AztecAddress>[]> =>
      Promise.resolve([{ alias: "zk.money", item: user }]),
    registerContract: async (instance, artifact, secretKey) => {
      if (secretKey) throw new Error("zk.money does not register contract keys for a dapp")
      log(`registered contract ${artifact?.name ?? "(class already known)"}`)
      await wallet.registerContract(instance, artifact)
    },
    registerContractClass: (artifact) => wallet.registerContractClass(artifact),

    simulateTx: async (exec, opts) => {
      if (!opts.from || !(opts.from as AztecAddress).equals?.(user)) {
        throw new Error("a dapp simulates as the connected account only")
      }
      const effective = { ...opts, from: user }
      // A public view reads only public state, which anyone can read from a node.
      const publicViews = exec.calls.every((c) => c.type === FunctionType.PUBLIC && c.isStatic)
      log(`${publicViews ? "public view" : "simulate"} ${exec.calls.map((c) => c.name).join(", ")}`)
      if (publicViews) return wallet.simulateTx(exec, effective)
      return askRead(
        { kind: "simulate", calls: await describe(exec.calls) },
        "simulateTx",
        [exec, effective],
        () => wallet.simulateTx(exec, effective),
      )
    },
    executeUtility: async (call, opts) => {
      const effective = { scopes: [user], authWitnesses: opts.authWitnesses }
      log(`private read ${call.name}`)
      return askRead(
        { kind: "utility", calls: await describe([call]) },
        "executeUtility",
        [call, effective],
        () => wallet.executeUtility(call, effective),
      )
    },
    getPrivateEvents: async (event, filter) => {
      const effective = { ...filter, scopes: [user] }
      const { contractAddress, scopes: _scopes, ...range } = effective
      log(`private events of ${contractAddress.toString().slice(0, 10)}…`)
      return askRead(
        {
          kind: "events",
          contract: contractAddress.toString(),
          event:
            (event as { eventSelector?: { toString(): string } }).eventSelector?.toString() ?? "?",
          range: JSON.stringify(range, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
        },
        "getPrivateEvents",
        [event, effective],
        () => wallet.getPrivateEvents(event, effective),
      )
    },

    sendTx: (async (exec: ExecutionPayload, opts: { wait?: unknown }) => {
      try {
        return await sendFromDapp(exec, opts)
      } catch (err) {
        console.error("[dapp] sendTx failed", err instanceof Error ? err.stack : String(err))
        log(`failed: ${err instanceof Error ? err.message.slice(0, 160) : String(err)}`)
        throw err
      }
    }) as unknown as Wallet["sendTx"],

    // zk.money finds every authorization a transaction asks for and signs them with it, so it signs
    // nothing here: a dapp-supplied hash would be an authorization the approval screen cannot show.
    createAuthWit: async (from, intent): Promise<AuthWitness> => {
      if (!from.equals(user)) throw new Error("zk.money authorizes for the connected account only")
      const hash =
        intent instanceof Fr
          ? intent
          : await computeAuthWitMessageHash(intent as never, await wallet.getChainInfo())
      log("ignored a separate authorization: zk.money asks with the transaction")
      return new AuthWitness(hash, [])
    },
    profileTx: () => Promise.reject(new Error("zk.money does not profile dapp transactions")),
    requestCapabilities: async (manifest: AppCapabilities): Promise<WalletCapabilities> => {
      const asked = deps.grants.missing(scopesOfCapabilities(manifest.capabilities))
      if (asked.length > 0) {
        try {
          const since = deps.grants.mark()
          await ask({ kind: "grant", scopes: asked })
          await passkeyConsent("requestCapabilities", { grant: asked })
          live()
          if (deps.grants.add(asked, since))
            log(`granted ${asked.length} read scope(s) until disconnect`)
          else log("read grants revoked during approval")
        } catch (err) {
          live()
          log("read grants declined: each read asks")
          console.warn("[dapp] read grants declined", err)
        }
      }
      // Every capability stays allowed: an ungranted read still runs, after its own approval.
      const granted = manifest.capabilities.map(
        (cap): GrantedCapability =>
          cap.type === "accounts" ? { ...cap, accounts: [{ alias: "zk.money", item: user }] } : cap,
      )
      return {
        version: CAPABILITY_VERSION,
        granted,
        wallet: { name: "zk.money", version: "dapp-connect-prototype" },
      }
    },
  }

  dapp.batch = (async (methods: { name: keyof Wallet; args: unknown[] }[]) => {
    const out = []
    for (const m of methods) {
      const fn = dapp[m.name] as (...a: unknown[]) => Promise<unknown>
      out.push({ name: m.name, result: await fn(...m.args) })
    }
    return out
  }) as unknown as Wallet["batch"]

  return dapp as Wallet
}

export type { ChainInfo }
