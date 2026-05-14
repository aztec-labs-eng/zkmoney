/**
 * Helper for the XMTP transfer lifecycle integration test. Spins up two
 * `@xmtp/node-sdk` `Client` instances on the `dev` env using freshly
 * generated random secp256k1 EOAs, both registered with the
 * `AztecSendTransferCodec` so the wire-format encode/decode flows
 * through the same codec the mobile + xmtp-bot share.
 *
 * Two important properties of this scaffolding:
 *
 *   1. **Random EOAs per run.** The `dev` XMTP environment is shared
 *      across all developers — deterministic key derivation would cause
 *      two concurrent runs to clobber each other's inboxes. Fresh keys
 *      mean each run gets a fresh inbox identity nobody else can touch.
 *   2. **Per-run dbPath under `os.tmpdir()`.** XMTP's MLS database is
 *      file-backed; sharing one location across runs would corrupt
 *      state. Each `twoPartyXmtpClients` call gets a temporary
 *      subdirectory that the caller can clean up via the returned
 *      `cleanup()`.
 */

import {
  Client,
  type DecodedMessage,
  type Signer,
  type XmtpEnv,
} from "@xmtp/node-sdk"
import type { ContentCodec } from "@xmtp/content-type-primitives"
import { secp256k1 } from "@noble/curves/secp256k1"
import { randomBytes } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

import {
  AztecSendTransferCodec,
  AztecSendTransferContentTypeId,
  deriveEvmAddress,
  signEip191,
  type AztecSendTransferContent,
} from "../../../src/index.js"

const IDENTIFIER_KIND_ETHEREUM = 0 as const

/** XMTP consent states (inlined from `@xmtp/node-bindings`'s const enum). */
const CONSENT_STATE_UNKNOWN = 0 as const
const CONSENT_STATE_ALLOWED = 1 as const

export interface ReceivedPaymentMetadata {
  senderInboxId: string
  content: AztecSendTransferContent
  sentAtNs: bigint
}

export interface InboxReader {
  /**
   * Resolve as soon as a stream-delivered `AztecSendTransfer` message
   * matches the predicate. Times out after `timeoutMs`.
   *
   * The reader streams `Unknown + Allowed` consent states, so brand-new
   * DMs from peers Bob has never seen before still deliver. Messages
   * received *before* `testStartNs` are skipped to ignore pollution from
   * concurrent test runs on the shared `dev` env.
   */
  waitFor(
    matcher: (content: AztecSendTransferContent) => boolean,
    timeoutMs?: number,
  ): Promise<ReceivedPaymentMetadata>
}

export interface TwoPartyXmtpResult {
  alice: { client: Client<unknown>; ethAddress: string; inboxId: string }
  bob: {
    client: Client<unknown>
    ethAddress: string
    inboxId: string
    reader: InboxReader
  }
  cleanup: () => Promise<void>
  /** ns-precision lower bound for "messages produced by this test run".
   *  Reads filter on `sentAtNs > testStartNs` so the assertion loop
   *  ignores pollution from concurrent runs sharing the `dev` env. */
  testStartNs: bigint
}

export async function twoPartyXmtpClients(env: XmtpEnv = "dev"): Promise<TwoPartyXmtpResult> {
  const aliceKey = generateSecpKey()
  const bobKey = generateSecpKey()
  const aliceAddress = deriveEvmAddress(aliceKey)
  const bobAddress = deriveEvmAddress(bobKey)

  const baseDir = mkdtempSync(join(tmpdir(), "obsidion-xmtp-it-"))
  const aliceDbPath = join(baseDir, "alice.db")
  const bobDbPath = join(baseDir, "bob.db")

  const aliceClient = await createClient(aliceKey, aliceAddress, env, aliceDbPath)
  const bobClient = await createClient(bobKey, bobAddress, env, bobDbPath)

  const testStartNs = BigInt(Date.now()) * 1_000_000n

  // Bob streams all incoming messages (including Unknown-consent DMs from
  // brand-new peers) into an in-memory queue. Mirrors xmtp-bot's
  // `streamAllMessages` pattern — polling list() does NOT pick up new DMs
  // until they've been explicitly accepted, but the stream does.
  const reader = await startInboxReader(bobClient, testStartNs)

  return {
    alice: { client: aliceClient, ethAddress: aliceAddress, inboxId: aliceClient.inboxId },
    bob: {
      client: bobClient,
      ethAddress: bobAddress,
      inboxId: bobClient.inboxId,
      reader,
    },
    testStartNs,
    cleanup: async () => {
      try {
        await reader.dispose()
      } catch {
        // best-effort
      }
      try {
        rmSync(baseDir, { recursive: true, force: true })
      } catch {
        // Best-effort. Sandbox FS cleanup failures should not fail the test.
      }
    },
  }
}

interface InternalInboxReader extends InboxReader {
  dispose: () => Promise<void>
}

async function startInboxReader(
  client: Client<unknown>,
  testStartNs: bigint,
): Promise<InternalInboxReader> {
  type Waiter = {
    matcher: (content: AztecSendTransferContent) => boolean
    resolve: (m: ReceivedPaymentMetadata) => void
  }
  const seen: ReceivedPaymentMetadata[] = []
  const waiters: Waiter[] = []

  const tryDeliver = (m: ReceivedPaymentMetadata) => {
    for (let i = 0; i < waiters.length; i += 1) {
      const w = waiters[i]
      if (w.matcher(m.content)) {
        waiters.splice(i, 1)
        w.resolve(m)
        return true
      }
    }
    seen.push(m)
    return false
  }

  await client.conversations.sync()
  const stream = await client.conversations.streamAllMessages({
    retryAttempts: Number.MAX_SAFE_INTEGER,
    retryDelay: 5_000,
    consentStates: [CONSENT_STATE_UNKNOWN, CONSENT_STATE_ALLOWED] as never,
    onValue: (msg: DecodedMessage<unknown>) => {
      // Skip our own messages.
      if (msg.senderInboxId === client.inboxId) return
      const sentAtNs = (msg as unknown as { sentAtNs?: bigint }).sentAtNs ?? 0n
      if (sentAtNs <= testStartNs) return
      const ct = msg.contentType
      if (!ct || !ct.sameAs(AztecSendTransferContentTypeId)) return
      tryDeliver({
        senderInboxId: msg.senderInboxId,
        content: msg.content as AztecSendTransferContent,
        sentAtNs,
      })
    },
    onError: () => {
      // Stream-level errors are surfaced via the per-test timeout when no
      // matching message arrives. The stream's own retryAttempts handles
      // transient transport failures.
    },
  })

  return {
    async waitFor(
      matcher: (content: AztecSendTransferContent) => boolean,
      timeoutMs: number = 4 * 60 * 1_000,
    ): Promise<ReceivedPaymentMetadata> {
      // First check anything we've already buffered (handy when a test
      // sends a message after another test received its bubble).
      const idx = seen.findIndex((m) => matcher(m.content))
      if (idx !== -1) {
        const [match] = seen.splice(idx, 1)
        return match
      }
      return new Promise<ReceivedPaymentMetadata>((resolve, reject) => {
        const waiter: Waiter = { matcher, resolve }
        waiters.push(waiter)
        const timer = setTimeout(() => {
          const at = waiters.indexOf(waiter)
          if (at !== -1) waiters.splice(at, 1)
          reject(
            new Error(
              `InboxReader.waitFor: matching AztecSendTransfer never arrived within ${timeoutMs}ms`,
            ),
          )
        }, timeoutMs)
        // Wrap resolve so the timer is cleared on success.
        const originalResolve = waiter.resolve
        waiter.resolve = (m) => {
          clearTimeout(timer)
          originalResolve(m)
        }
      })
    },
    async dispose() {
      try {
        await stream.end()
      } catch {
        // best-effort
      }
    },
  }
}

function generateSecpKey(): Uint8Array {
  // 32 raw bytes, in-range for secp256k1. retry on the (vanishingly rare)
  // case we draw zero / ≥ N.
  for (;;) {
    const key = randomBytes(32)
    try {
      // `getPublicKey` throws on invalid scalars.
      secp256k1.getPublicKey(key, true)
      return new Uint8Array(key)
    } catch {
      // try again
    }
  }
}

function buildSigner(privateKey: Uint8Array, ethAddress: string): Signer {
  return {
    type: "EOA",
    getIdentifier: () => ({
      identifier: ethAddress.toLowerCase(),
      identifierKind: IDENTIFIER_KIND_ETHEREUM,
    }),
    signMessage: (message: string): Uint8Array => {
      const hex = signEip191(privateKey, message)
      // signEip191 returns 0x-prefixed 65-byte sig; strip prefix + hex-decode.
      const bytes = new Uint8Array(65)
      for (let i = 0; i < 65; i++) {
        bytes[i] = parseInt(hex.slice(2 + i * 2, 4 + i * 2), 16)
      }
      return bytes
    },
  }
}

async function createClient(
  privateKey: Uint8Array,
  ethAddress: string,
  env: XmtpEnv,
  dbPath: string,
): Promise<Client<unknown>> {
  const signer = buildSigner(privateKey, ethAddress)
  const codec = new AztecSendTransferCodec() as unknown as ContentCodec
  // dbEncryptionKey: 32 bytes is the SDK's standard length.
  const dbEncryptionKey = new Uint8Array(randomBytes(32))
  return Client.create(signer, {
    env,
    dbEncryptionKey,
    dbPath,
    codecs: [codec],
  })
}

export function identifierFor(ethAddress: string) {
  return {
    identifier: ethAddress.toLowerCase(),
    identifierKind: IDENTIFIER_KIND_ETHEREUM,
  }
}
