import { join } from "path"
import { CloudFrontClient, CreateInvalidationCommand } from "@aws-sdk/client-cloudfront"
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { DEFAULT_PROFILES_DIR, loadProfileFile } from "./profiles.ts"
import { type ConfigProfile, parseConfigProfile } from "./schema.ts"

/**
 * The published document is the source of truth for what versions exist: reconcile and promote both
 * read it, change one thing, and write it back. Nothing about a profile lives in git except the seed
 * a brand-new profile starts from.
 *
 * Read-modify-write against one object needs a guard, or two concurrent reconciles silently lose one
 * of the two versions. S3 supplies it: read the ETag, write with `If-Match`, and treat a 412 as
 * "someone else wrote first, start over". A profile that does not exist yet is created with
 * `If-None-Match: *`, which fails the same way if two callers race to create it.
 */

export const PROFILE_CACHE_CONTROL = "public, max-age=60, must-revalidate"

export interface StoredProfile {
  profile: ConfigProfile
  /** Absent when the document does not exist yet — the write then creates it. */
  etag?: string
}

export interface ProfileStoreClients {
  s3: Pick<S3Client, "send">
  cloudfront?: Pick<CloudFrontClient, "send">
}

export class ConcurrentProfileWrite extends Error {
  constructor(key: string) {
    super(`${key} changed underneath this write; re-read it and retry`)
    this.name = "ConcurrentProfileWrite"
  }
}

export function profileKey(profileId: string): string {
  return `profiles/${profileId}.json`
}

/** The checked-in document a profile starts life from, before anything has been published. */
export function loadProfileSeed(profileId: string): ConfigProfile {
  const path = join(DEFAULT_PROFILES_DIR, `${profileId}.json`)
  try {
    return loadProfileFile(path).profile
  } catch (error) {
    throw new Error(
      `no published profile "${profileId}" and no usable seed: ${error instanceof Error ? error.message : error}`,
    )
  }
}

function isNotFound(error: unknown): boolean {
  const name = (error as { name?: string }).name
  const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
  return name === "NoSuchKey" || name === "NotFound" || status === 404
}

function isPreconditionFailed(error: unknown): boolean {
  const name = (error as { name?: string }).name
  const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
  return name === "PreconditionFailed" || status === 412 || status === 409
}

export class ProfileStore {
  constructor(
    readonly bucket: string,
    readonly clients: ProfileStoreClients,
    readonly distributionId?: string,
  ) {}

  static aws(bucket: string, region: string, distributionId?: string): ProfileStore {
    return new ProfileStore(
      bucket,
      { s3: new S3Client({ region }), cloudfront: distributionId ? new CloudFrontClient({ region }) : undefined },
      distributionId,
    )
  }

  /** The live document, or the checked-in seed when nothing has been published yet. */
  async read(profileId: string): Promise<StoredProfile> {
    const key = profileKey(profileId)
    let result: { Body?: { transformToString(): Promise<string> }; ETag?: string }
    try {
      result = (await this.clients.s3.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }) as Parameters<S3Client["send"]>[0],
      )) as { Body?: { transformToString(): Promise<string> }; ETag?: string }
    } catch (error) {
      if (!isNotFound(error)) throw error
      return { profile: loadProfileSeed(profileId) }
    }
    const body = await result.Body?.transformToString()
    if (!body) throw new Error(`published profile ${key} is empty`)
    return { profile: parseConfigProfile(JSON.parse(body)), etag: result.ETag }
  }

  /**
   * Write the document back, conditional on nobody having written since `expectedEtag` (or on the
   * object not existing, when creating). Invalidates the profile path so consumers see it: a
   * document nobody can fetch is not published.
   */
  async write(profile: ConfigProfile, expectedEtag?: string): Promise<void> {
    const key = profileKey(profile.profileId)
    const body = `${JSON.stringify(parseConfigProfile(profile), null, 2)}\n`
    try {
      await this.clients.s3.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ContentType: "application/json",
          CacheControl: PROFILE_CACHE_CONTROL,
          ...(expectedEtag ? { IfMatch: expectedEtag } : { IfNoneMatch: "*" }),
        }) as Parameters<S3Client["send"]>[0],
      )
    } catch (error) {
      if (isPreconditionFailed(error)) throw new ConcurrentProfileWrite(key)
      throw error
    }
    if (!this.distributionId) return
    if (!this.clients.cloudfront) throw new Error("distributionId set but no CloudFront client supplied")
    await this.clients.cloudfront.send(
      new CreateInvalidationCommand({
        DistributionId: this.distributionId,
        InvalidationBatch: {
          CallerReference: `${profile.profileId}-${profile.publishedAt}`,
          Paths: { Quantity: 1, Items: [`/${key}`] },
        },
      }) as Parameters<CloudFrontClient["send"]>[0],
    )
  }
}
