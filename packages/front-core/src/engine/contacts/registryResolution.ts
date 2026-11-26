/**
 * A page's Registry tag resolution, over the read its chain holds. Two call modes: debounced
 * type-ahead reads the page's cached manifest tuple (no fetch per keystroke); the commit path
 * (add-contact confirm, handshake verifyTag) refetches the manifest so a rotation between
 * resolution and commit never persists a stale record.
 */

import { TagValidationError } from "../../core/services/RegistryTagResolver"
import type { PageChainCore } from "../page/pageChain"

/** What a resolution reads: the page's chain. */
type RegistryPage = { chain: Pick<PageChainCore, "resolveTag"> }

/** Type-ahead resolution over the cached manifest tuple. */
export const resolveTagTypeAhead = (page: RegistryPage, tag: string) =>
  page.chain.resolveTag(tag, { fresh: false, signIn: false })

/** Commit-time resolution: fresh manifest fetch. */
export const resolveTagForCommit = (page: RegistryPage, tag: string) =>
  page.chain.resolveTag(tag, { fresh: true, signIn: false })

/**
 * Sign-in's type-ahead resolution: a tag still bound to one of the profile's retired rollups also
 * resolves, since sign-in admits its account until it migrates. Never for a payment.
 */
export const resolveSignInTag = (page: RegistryPage, tag: string) =>
  page.chain.resolveTag(tag, { fresh: false, signIn: true })

/** {@link resolveSignInTag} over a fresh manifest. */
export const resolveSignInTagForCommit = (page: RegistryPage, tag: string) =>
  page.chain.resolveTag(tag, { fresh: true, signIn: true })

/**
 * scanCore's authoritative registry cross-check: registered identity, `null` for a
 * non-discoverable tag (notFound / staleRollup / invalid), throws on transport failure so the
 * handshake core fails open. Reads a fresh manifest — never the type-ahead cache.
 */
export async function verifyTag(
  page: RegistryPage,
  tag: string,
): Promise<{ l2Address?: string; xmtpAddress?: string } | null> {
  try {
    const r = await resolveTagForCommit(page, tag)
    if (r.status !== "resolved") return null
    return { l2Address: r.l2Address, xmtpAddress: r.xmtpAddress ?? undefined }
  } catch (e) {
    if (e instanceof TagValidationError) return null
    throw e
  }
}
