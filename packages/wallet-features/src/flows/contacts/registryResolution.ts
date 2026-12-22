import {
  WalletError,
  type PageChainCore,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"

type RegistryPage = { chain: Pick<PageChainCore, "resolveTag"> }

export const resolveTagViaRegistry = (page: RegistryPage, tag: string) =>
  page.chain.resolveTag(tag, { fresh: false, signIn: false })

export const resolveTagForCommit = (page: RegistryPage, tag: string) =>
  page.chain.resolveTag(tag, { fresh: true, signIn: false })

export const resolveSignInTag = (page: RegistryPage, tag: string) =>
  page.chain.resolveTag(tag, { fresh: false, signIn: true })

export const resolveSignInTagForCommit = (page: RegistryPage, tag: string) =>
  page.chain.resolveTag(tag, { fresh: true, signIn: true })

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

export async function verifyTag(
  page: RegistryPage,
  tag: string,
): Promise<{ l2Address?: string; xmtpAddress?: string } | null> {
  const r = await readTagForCommit(page, tag)
  if (r.status !== "resolved") return null
  return { l2Address: r.l2Address, xmtpAddress: r.xmtpAddress ?? undefined }
}
