import { Fr } from "@aztec/aztec.js/fields"
import { BasePaylinkProcessor, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js"
import { ContractName } from "../../contractService/types.js"
import { DEFAULT_CONTRACTS } from "../../contractService/constants.js"
import { CommitmentInput, TwitterCommitmentInput, ClaimInput, TwitterClaimInput } from "../types.js"
import { Buffer } from "buffer"
import {
  ParsedHashingData,
  parseHashingData,
} from "../../../twitter/att_verifier_parsing/src/index.js"
import assert from "assert"
import { sha256 } from "@aztec/foundation/crypto/sha256"

const MAX_RESPONSE_NUM = 1
const ALLOWED_URLS = ["https://api.x.com"]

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
    let username = typeof input === "string" ? input : (input as TwitterCommitmentInput).username

    // assert(typeof username === "string", "Username must be a string")

    // // The string must be quoted
    // // assumption is that the actual twitter username is valid
    // // Remove all leading/trailing quotes (both single and double)
    // username = username.replace(/^["']|["']$/g, "")
    // assert(username.length > 0, "Username must not be empty")
    // username = `"${username}"`

    const usernameBytes = Buffer.from(username, "utf8")
    const usernameHash = sha256(usernameBytes)
    const usernameFr = Fr.fromBufferReduce(Buffer.from(usernameHash))
    return usernameFr
  }

  /**
   * Get the twitter_tls contract name
   */
  getContractName(): ContractName {
    return DEFAULT_CONTRACTS.twitterTLS
  }

  /**
   * Get the L1 contract name for Twitter paylinks
   */
  getL1ContractName(): ContractName {
    return DEFAULT_CONTRACTS.l1TwitterTLS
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
    })
  }
}
