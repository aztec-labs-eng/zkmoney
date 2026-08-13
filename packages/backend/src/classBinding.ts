/**
 * Confirming that the class a deploy computed is the class actually bound on chain.
 *
 * Kept dependency-free, like `registryRecord`, so the deploy script and its tests both consume it
 * without the heavy @aztec/@oxide imports — the deploy path is not typecheckable or runnable without
 * a built SDK and compiled Noir artifacts, and this logic is too load-bearing to go unexercised.
 */

import type { DeployedCode } from "./registryRecord.js"

/**
 * How long to give the node to report a freshly deployed instance before giving up on confirming it.
 * A deploy has just landed the tx, so the instance is usually visible immediately; the retries cover
 * the node lagging the tx rather than a genuine mismatch.
 */
export const CLASS_BINDING_ATTEMPTS = 5
export const CLASS_BINDING_DELAY_MS = 2000

/** Only what confirmation needs: the node's view of what class is bound at an address. */
export interface ClassBindingSource {
  getNodeContractClassId(address: { toString(): string }): Promise<string | undefined>
}

export interface ConfirmClassBindingOptions {
  attempts?: number
  delayMs?: number
  sleep?: (ms: number) => Promise<void>
  log?: Pick<Console, "log" | "warn" | "error">
}

/**
 * Turn artifact-derived code into *confirmed* code by asking the node what class is actually bound at
 * the address.
 *
 * The class id is what a wallet verifies an instance against, so recording one we only computed
 * locally proves nothing: it is equally consistent with a resumed run, an imported address, or a
 * pre-existing instance running different code. On a match the class id survives and becomes client
 * config. On a mismatch — or when the node cannot confirm it — the artifact hash is kept as audit
 * evidence but the class id is withheld, so `projectContract` refuses to compose a profile from the
 * record rather than publishing an entry no wallet can verify.
 *
 * The deploy is not failed for this. The contract is deployed either way, and a loud gap in the
 * release record is both safer and more actionable than a deploy that dies after the tx landed.
 */
export async function confirmClassBinding(
  contractName: string,
  address: { toString(): string },
  code: DeployedCode,
  source: ClassBindingSource,
  options: ConfirmClassBindingOptions = {},
): Promise<DeployedCode> {
  if (!code.classId) return code

  const attempts = options.attempts ?? CLASS_BINDING_ATTEMPTS
  const delayMs = options.delayMs ?? CLASS_BINDING_DELAY_MS
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const log = options.log ?? console

  for (let attempt = 1; attempt <= attempts; attempt++) {
    let live: string | undefined
    try {
      live = await source.getNodeContractClassId(address)
    } catch (error) {
      log.warn(
        `   ⚠️  ${contractName}: node lookup failed (attempt ${attempt}/${attempts}): ${
          error instanceof Error ? error.message : error
        }`,
      )
    }

    if (live === code.classId) {
      log.log(`   🔗 ${contractName}: node confirms class ${live} at ${address.toString()}`)
      return code
    }

    // The node knows the address and disagrees. Retrying cannot change that.
    if (live !== undefined) {
      log.error(
        `   ❌ ${contractName}: node reports class ${live} at ${address.toString()}, but this build's ` +
          `artifact computes ${code.classId}. Recording the address without a class id — the profile ` +
          `cannot be composed until this is resolved.`,
      )
      return withoutClassId(code)
    }

    if (attempt < attempts) await sleep(delayMs)
  }

  log.error(
    `   ❌ ${contractName}: node never reported an instance at ${address.toString()}; recording the ` +
      `address without a class id rather than one nothing has confirmed.`,
  )
  return withoutClassId(code)
}

function withoutClassId(code: DeployedCode): DeployedCode {
  return code.artifactHash ? { artifactHash: code.artifactHash } : {}
}
