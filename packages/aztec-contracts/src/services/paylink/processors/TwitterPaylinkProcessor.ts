import { Fr } from "@aztec/aztec.js/fields"
import { BasePaylinkProcessor, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js"
import { ContractName } from "../../contractService/types.js"
import { DEFAULT_CONTRACTS } from "../../contractService/constants.js"
import { PaylinkType } from "../../PaylinkService.js"
import { CommitmentInput, TwitterCommitmentInput, ClaimInput, TwitterClaimInput } from "../types.js"
import { sha256 } from "@noble/hashes/sha2"
import { Buffer } from "buffer"
import {
  ParsedHashingData,
  parseHashingData,
} from "../../../twitter/att_verifier_parsing/src/index.js"

const MAX_RESPONSE_NUM = 1
const ALLOWED_URLS = ["https://api.x.com"]
const GRUMPKIN_BATCH_SIZE = 253

/**
 * Processor for Twitter-based paylinks using zkTLS
 * Commits to the SHA-256 hash of the Twitter username
 */
export class TwitterPaylinkProcessor extends BasePaylinkProcessor {
  /**
   * Compute Twitter username hash using SHA-256
   * The username is hashed as it appears in the Twitter API response (quoted string)
   * @param input - Twitter username string or TwitterCommitmentInput
   * @returns The username hash as Fr
   */
  async computeCommitmentHash(input: CommitmentInput): Promise<Fr> {
    const username = typeof input === "string" ? input : (input as TwitterCommitmentInput).username

    // Twitter username is hashed as a quoted string (e.g., '"username"')
    // This matches the format from the Twitter API zkTLS attestation
    const quotedUsername = `"${username}"`
    const usernameBytes = Buffer.from(quotedUsername, "utf8")
    const usernameHash = sha256(usernameBytes)
    const usernameFr = Fr.fromBuffer(Buffer.from(usernameHash))

    return usernameFr
  }

  /**
   * Get the twitter_tls contract name
   */
  getContractName(): ContractName {
    return DEFAULT_CONTRACTS.twitterTLS
  }

  /**
   * Get constructor arguments for twitter_tls contract
   * Does NOT include registry_address (not needed for Twitter zkTLS)
   */
  getConstructorArgs(args: PaylinkConstructorArgs): unknown[] {
    return [
      args.amount,
      args.hash,
      args.token,
      args.from_claimable,
      args.until_claimable,
      // No registry_address for Twitter paylinks!
    ]
  }

  /**
   * Parse raw AttestationFile into ParsedHashingData for TwitterZKTLSService.
   * @param proof - Raw AttestationFile from the zkTLS provider
   */
  async prepareClaimInputs(proof: ClaimInput): Promise<ParsedHashingData> {
    return parseHashingData(proof as TwitterClaimInput, {
      maxResponseNum: MAX_RESPONSE_NUM,
      allowedUrls: ALLOWED_URLS,
      grumpkinBatchSize: GRUMPKIN_BATCH_SIZE,
    })
  }

  /**
   * Get paylink type
   */
  getPaylinkType(): PaylinkType {
    return "twitter"
  }
}
