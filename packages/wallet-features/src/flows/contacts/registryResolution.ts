/**
 * A page's Registry tag resolution, over the read its chain holds. Two call modes: debounced
 * type-ahead reads the page's cached manifest tuple (no fetch per keystroke); the commit path
 * (add-contact confirm, a connect's or a request's tag check) refetches the manifest so a rotation between
 * resolution and commit never persists a stale record.
 */

import {
  WalletError,
  type PageChainCore,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"

/** What a resolution reads: the page's chain. */
type RegistryPage = { chain: Pick<PageChainCore, "resolveTag"> }

/** Type-ahead resolution over the cached manifest tuple. */
export const resolveTagViaRegistry = (page: RegistryPage, tag: string) =>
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
 * {@link resolveTagForCommit}, with an invalid tag read as unregistered. A transport failure throws.
 * scanCore's cross-check of a connect's tag.
 */
export async function readTagForCommit(
  page: RegistryPage,
  tag: string,
): Promise<RegistryTagResolution> {
  try {
    return await resolveTagForCommit(page, tag)
  } catch (e) {
    if (e instanceof WalletError && e.code === "name.invalid") return { status: "notFound" }
    throw e
  }
}

/**
 * The tag's registered identity, `null` for a non-discoverable tag (notFound / staleRollup /
 * invalid); throws on transport failure. Binds a request's sender and a split's members. Reads a
 * fresh manifest, never the type-ahead cache.
 */
export async function verifyTag(
  page: RegistryPage,
  tag: string,
): Promise<{ l2Address?: string; xmtpAddress?: string } | null> {
  const r = await readTagForCommit(page, tag)
  if (r.status !== "resolved") return null
  return { l2Address: r.l2Address, xmtpAddress: r.xmtpAddress ?? undefined }
}
