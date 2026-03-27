import { useState, useCallback, useRef } from "react"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { deriveKeys } from "@aztec/aztec.js/keys"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import type { AztecNode } from "@aztec/aztec.js/node"
import { Contract } from "@aztec/aztec.js/contracts"
import {
  computeContractAddressFromInstance,
  type ContractInstance,
  type ContractInstanceWithAddress,
} from "@aztec/stdlib/contract"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { AccountManager } from "@aztec/aztec.js/wallet"
import { SingleKeyAccountContract } from "@aztec/accounts/single_key"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/aztec.js/abi"
import { getPXEConfig } from "@aztec/pxe/config"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  parsePaylinkUrl,
  type ParsedPaylinkData,
  prepareJwtFromProvider,
  computeNonce,
  PublicKeyRegistry,
  encodeJwtInput,
} from "src/lib/paylinkUrl"
import { postWithdraw, pollWithdrawJob } from "src/lib/relayerApi"
import {
  AZTEC_NODE_URL,
  EMAIL_REGISTRY_ADDRESS,
  L1_CHAIN_ID,
  L2_BRIDGE_ADDRESS,
  L2_TOKEN_ADDRESS,
  PAYLINK_STORAGE_URL,
  PORTAL_ADDRESS,
  RELAYER_ACCOUNT_ADDRESS,
} from "src/config/relayer"
import {
  getSponsoredFeePaymentMethod,
  getSponsoredFPCInstance,
  ObsidionWallet,
} from "@obsidion/sdk"

import { parseHashingData, type AttestationFile, type ParsedHashingData } from "@obsidion/sdk"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"

// Artifact JSONs
import l1SendToEmailArtifactJson from "../../../aztec-contracts/src/artifacts/target/l1_send_to_email/l1_send_to_email-L1SendToEmail.json"
import l1TwitterTlsArtifactJson from "../../../aztec-contracts/src/artifacts/target/l1_twitter_tls/l1_twitter_tls-L1TwitterTLS.json"
import tokenArtifactJson from "../../../aztec-contracts/src/artifacts/target/wonderland_token/token_contract-Token.json"
import bridgeArtifactJson from "../../../aztec-contracts/src/artifacts/target/token_bridge/obsidion_token_bridge-ObsidionTokenBridge.json"
import emailRegistryArtifactJson from "../../../aztec-contracts/src/artifacts/target/email_registry/email_registry-EmailRegistry.json"

const MAX_RESPONSE_NUM = 1
const ALLOWED_URLS = ["https://api.x.com"]

// ── Types ─────────────────────────────────────────────────────────────────────

export type ClaimStep = "idle" | "parsing" | "ready" | "claiming" | "withdrawing" | "done" | "error"

export interface ClaimState {
  step: ClaimStep
  amount?: string
  error?: string
  withdrawResult?: { txHash: string; amount: string; recipient: string }
}

export interface UseClaimPaylinkReturn {
  state: ClaimState
  parseUrl: (url: string) => Promise<void>
  nonce: string | null
  paylinkType: string | null
  submitEmailClaim: (l1Recipient: `0x${string}`, jwt: string) => Promise<void>
  submitTwitterClaim: (
    l1Recipient: `0x${string}`,
    attestationFile: AttestationFile,
  ) => Promise<void>
  reset: () => void
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useClaimPaylink(): UseClaimPaylinkReturn {
  const [state, setState] = useState<ClaimState>({ step: "idle" })
  const [nonce, setNonce] = useState<string | null>(null)
  const [paylinkType, setPaylinkType] = useState<string | null>(null)

  const ctxRef = useRef<{
    parsedData: ParsedPaylinkData
    node: AztecNode
    wallet: ObsidionWallet
    accountAddress: AztecAddress
    paylinkAddress: AztecAddress
    noncePreimage: bigint
    claimerSecret: Fr
    claimerSalt: Fr
    paylinkType: string
    paylinkArtifact: ReturnType<typeof loadContractArtifact>
  } | null>(null)

  const parseUrl = useCallback(async (url: string) => {
    try {
      setState({ step: "parsing" })

      // 1. Decrypt the paylink URL
      const parsedData = await parsePaylinkUrl(url, PAYLINK_STORAGE_URL)
      console.log("parsedData: ", parsedData)

      // 2. Create Aztec node client + in-browser PXE
      const node = createAztecNodeClient(AZTEC_NODE_URL)
      const pxeConfig = getPXEConfig()
      pxeConfig.proverEnabled = false
      pxeConfig.dataDirectory = `pxe-claim-${Date.now()}`

      const wallet = await ObsidionWallet.create(node, pxeConfig)

      // 3. Create ephemeral Schnorr account (registered but not deployed)
      const claimerSecret = Fr.random()
      const claimerSalt = Fr.random()
      const sk = deriveMasterIncomingViewingSecretKey(claimerSecret)
      const accountContract = new SingleKeyAccountContract(GrumpkinScalar.fromBuffer(sk.toBuffer()))
      const accountManager = await AccountManager.create(
        wallet,
        claimerSecret,
        accountContract,
        claimerSalt,
      )

      const userAccount = await accountManager.getAccount()
      await wallet.setAccounts([userAccount])
      const accountAddress = userAccount.getAddress()

      // add to the pxe
      await wallet.registerContract(
        accountManager.getInstance(),
        await accountContract.getContractArtifact(),
        userAccount.getSecretKey(),
      )

      // 4. Register token, bridge, and paylink contracts on the ephemeral PXE
      const l2TokenAddress = AztecAddress.fromString(L2_TOKEN_ADDRESS)
      const l2BridgeAddress = AztecAddress.fromString(L2_BRIDGE_ADDRESS)
      const emailRegistryAddress = AztecAddress.fromString(EMAIL_REGISTRY_ADDRESS)
      const relayerAccountAddress = AztecAddress.fromString(RELAYER_ACCOUNT_ADDRESS)

      const emailRegistryArtifact = loadContractArtifact(
        emailRegistryArtifactJson as unknown as NoirCompiledContract,
      )
      const emailRegistryInstance = await node.getContract(emailRegistryAddress)
      if (emailRegistryInstance) {
        await wallet.registerContract(emailRegistryInstance, emailRegistryArtifact)
      }

      const tokenArtifact = loadContractArtifact(
        tokenArtifactJson as unknown as NoirCompiledContract,
      )
      const tokenInstance = await node.getContract(l2TokenAddress)
      if (tokenInstance) {
        await wallet.registerContract(tokenInstance, tokenArtifact)
      }

      const bridgeArtifact = loadContractArtifact(
        bridgeArtifactJson as unknown as NoirCompiledContract,
      )
      const bridgeInstance = await node.getContract(l2BridgeAddress)
      if (bridgeInstance) {
        await wallet.registerContract(bridgeInstance, bridgeArtifact)
      }

      await wallet.registerSender(relayerAccountAddress)

      // Register the paylink contract — select artifact based on paylink type
      const detectedPaylinkType = parsedData.paylinkType ?? "l1SendToEmail"
      setPaylinkType(detectedPaylinkType)

      const isTwitter = detectedPaylinkType === "l1TwitterTLS"
      console.log("isTwitter", isTwitter)
      const paylinkArtifactJson = isTwitter ? l1TwitterTlsArtifactJson : l1SendToEmailArtifactJson
      const paylinkArtifact = loadContractArtifact(
        paylinkArtifactJson as unknown as NoirCompiledContract,
      )

      const paylinkSecret = Fr.fromString(parsedData.secret)
      const initHash = Fr.fromString(parsedData.initHash)
      const publicKeys = (await deriveKeys(paylinkSecret)).publicKeys
      const classId = (await getContractClassFromArtifact(paylinkArtifact)).id

      const preInstance: ContractInstance = {
        currentContractClassId: classId,
        originalContractClassId: classId,
        initializationHash: initHash,
        publicKeys,
        salt: new Fr(0n),
        deployer: l2BridgeAddress,
        version: 1,
      }
      const paylinkAddress = await computeContractAddressFromInstance(preInstance)
      console.log("[claim] paylink instance:", paylinkAddress.toString())
      const paylinkInstanceFromNode = await node.getContract(paylinkAddress)
      // In this flow the paylink may be a pre-addressed instance initialized via
      // bridge.claim_private -> constructor, so node.getContract can be null.
      const paylinkInstance: ContractInstanceWithAddress = paylinkInstanceFromNode
        ? paylinkInstanceFromNode
        : {
            ...preInstance,
            address: paylinkAddress,
          }
      await wallet.registerContract(paylinkInstance, paylinkArtifact, paylinkSecret)

      // 5. Compute nonce for Google Sign-In (email paylinks only)
      let noncePreimage = 0n
      if (!isTwitter) {
        noncePreimage = Fr.random().toBigInt()
        const oauthNonce = computeNonce(noncePreimage, accountAddress.toBigInt())
        setNonce(oauthNonce)
      }

      ctxRef.current = {
        parsedData,
        node,
        wallet,
        accountAddress,
        paylinkAddress,
        noncePreimage,
        claimerSecret,
        claimerSalt,
        paylinkType: detectedPaylinkType,
        paylinkArtifact,
      }

      setState({ step: "ready", amount: parsedData.amount })
    } catch (err) {
      setState({
        step: "error",
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }, [])

  const submitEmailClaim = useCallback(
    async (l1Recipient: `0x${string}`, jwtCredential: string) => {
      const ctx = ctxRef.current
      if (!ctx) {
        setState({ step: "error", error: "No claim context" })
        return
      }

      try {
        setState((prev) => ({ ...prev, step: "claiming" }))

        const {
          parsedData,
          wallet,
          accountAddress,
          noncePreimage,
          paylinkAddress,
          claimerSecret,
          claimerSalt,
        } = ctx
        const l2TokenAddress = AztecAddress.fromString(L2_TOKEN_ADDRESS)
        const l2BridgeAddress = AztecAddress.fromString(L2_BRIDGE_ADDRESS)
        const emailRegistryAddress = AztecAddress.fromString(EMAIL_REGISTRY_ADDRESS)
        const relayerAccountAddress = AztecAddress.fromString(RELAYER_ACCOUNT_ADDRESS)

        ;(wallet as unknown as { scopesFrom: (from: AztecAddress) => AztecAddress[] }).scopesFrom = (
          from: AztecAddress,
        ) => (from.isZero() ? [] : [from, paylinkAddress])
        await wallet.registerSender(l2BridgeAddress)
        await wallet.registerSender(relayerAccountAddress)
        await wallet.registerSender(paylinkAddress)

        // 1. Prepare JWT
        const publicKeyRegistry = new PublicKeyRegistry()
        const { input } = await prepareJwtFromProvider(
          jwtCredential,
          noncePreimage,
          publicKeyRegistry,
          "google",
        )
        const encodedJwt = encodeJwtInput(input)

        // 2. Build authwit (signed with paylink secret)
        const l1SendToEmailArtifact = loadContractArtifact(
          l1SendToEmailArtifactJson as unknown as NoirCompiledContract,
        )
        const paylinkSecret = Fr.fromString(parsedData.secret)

        const paylinkContract = Contract.at(paylinkAddress, l1SendToEmailArtifact, wallet)
        const tokenArtifact = loadContractArtifact(
          tokenArtifactJson as unknown as NoirCompiledContract,
        )
        const tokenContract = Contract.at(l2TokenAddress, tokenArtifact, wallet)

        const burnCall = tokenContract.methods.burn_private(
          paylinkAddress,
          BigInt(parsedData.amount),
          0,
        )
        const chainInfo = await wallet.getChainInfo()
        const messageHash = await computeAuthWitMessageHash(
          { caller: l2BridgeAddress, action: burnCall },
          chainInfo,
        )
        const signingKey = GrumpkinScalar.fromBuffer(
          deriveMasterIncomingViewingSecretKey(paylinkSecret).toBuffer(),
        )
        const schnorr = new Schnorr()
        const signature = await schnorr.constructSignature(messageHash.toBuffer(), signingKey)
        const authwit = new AuthWitness(messageHash, [...signature.toBuffer()])

        const balance = await tokenContract.methods.balance_of_private(paylinkAddress).simulate({
          from: paylinkAddress,
          scopes: [paylinkAddress],
        })
        console.log("balance", balance.toString())

        // Force paylink note discovery into this fresh PXE before claiming.
        // await paylinkContract.methods.sync_state().simulate({ from: paylinkAddress })

        // 4. Claim
        const l1RecipientEthAddress = EthAddress.fromString(l1Recipient)
        const interaction = paylinkContract.methods.claim(
          encodedJwt,
          l2TokenAddress,
          emailRegistryAddress,
          l2BridgeAddress,
          new Fr(L1_CHAIN_ID),
          l1RecipientEthAddress,
          EthAddress.fromString(PORTAL_ADDRESS),
        )

        const sponsoredFPCInstance = await getSponsoredFPCInstance()

        console.log("registering sponsored fpc contract...")
        await wallet.pxe.registerContract({
          instance: sponsoredFPCInstance,
          artifact: SponsoredFPCContractArtifact,
        })

        const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

        const sim = await interaction.simulate({
          from: accountAddress,
          authWitnesses: [authwit],
          fee: { paymentMethod: sponsoredFeePaymentMethod },
          scopes: [paylinkAddress, accountAddress],
        })
        console.log("sim", sim)

        const claimReceipt = await interaction.send({
          from: accountAddress,
          authWitnesses: [authwit],
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        })

        const claimBlockNumber = claimReceipt.blockNumber!

        setState((prev) => ({ ...prev, step: "withdrawing" }))

        const withdrawJob = await postWithdraw({
          blockNumber: claimBlockNumber,
          amount: parsedData.amount,
          recipient: l1Recipient,
        })

        const result = await pollWithdrawJob(withdrawJob.jobId)

        setState({
          step: "done",
          amount: parsedData.amount,
          withdrawResult: result.result,
        })
      } catch (err) {
        setState((prev) => ({
          ...prev,
          step: "error",
          error: err instanceof Error ? err.message : String(err),
        }))
      }
    },
    [],
  )

  const submitTwitterClaim = useCallback(
    async (l1Recipient: `0x${string}`, attestationFile: AttestationFile) => {
      console.log("submitTwitterClaim", l1Recipient, JSON.stringify(attestationFile, null, 2))
      const ctx = ctxRef.current
      if (!ctx) {
        setState({ step: "error", error: "No claim context" })
        return
      }

      try {
        setState((prev) => ({ ...prev, step: "claiming" }))

        const { parsedData, wallet, accountAddress, paylinkAddress, paylinkArtifact } = ctx
        const l2TokenAddress = AztecAddress.fromString(L2_TOKEN_ADDRESS)
        const l2BridgeAddress = AztecAddress.fromString(L2_BRIDGE_ADDRESS)
        const relayerAccountAddress = AztecAddress.fromString(RELAYER_ACCOUNT_ADDRESS)

        ;(wallet as unknown as { scopesFrom: (from: AztecAddress) => AztecAddress[] }).scopesFrom = (
          from: AztecAddress,
        ) => (from.isZero() ? [] : [from, paylinkAddress])

        await wallet.registerSender(l2BridgeAddress)
        await wallet.registerSender(relayerAccountAddress)
        await wallet.registerSender(paylinkAddress)

        // 1. Parse the attestation file into contract-ready data
        const attestation: ParsedHashingData = parseHashingData(attestationFile, {
          maxResponseNum: MAX_RESPONSE_NUM,
          allowedUrls: ALLOWED_URLS,
        })

        // 2. Build authwit (signed with paylink secret)
        const paylinkSecret = Fr.fromString(parsedData.secret)
        const paylinkContract = Contract.at(paylinkAddress, paylinkArtifact, wallet)
        const tokenArtifact = loadContractArtifact(
          tokenArtifactJson as unknown as NoirCompiledContract,
        )
        const tokenContract = Contract.at(l2TokenAddress, tokenArtifact, wallet)

        const burnCall = tokenContract.methods.burn_private(
          paylinkAddress,
          BigInt(parsedData.amount),
          0,
        )
        const chainInfo = await wallet.getChainInfo()
        const messageHash = await computeAuthWitMessageHash(
          { caller: l2BridgeAddress, action: burnCall },
          chainInfo,
        )
        const signingKey = GrumpkinScalar.fromBuffer(
          deriveMasterIncomingViewingSecretKey(paylinkSecret).toBuffer(),
        )
        const schnorr = new Schnorr()
        const signature = await schnorr.constructSignature(messageHash.toBuffer(), signingKey)
        const authwit = new AuthWitness(messageHash, [...signature.toBuffer()])

        // 3. Claim via L1TwitterTLS contract
        const l1RecipientEthAddress = EthAddress.fromString(l1Recipient)
        const interaction = paylinkContract.methods.claim(
          attestation.publicKeyX,
          attestation.publicKeyY,
          attestation.hash,
          attestation.signature,
          attestation.requestUrls[0],
          attestation.allowedUrls[0],
          attestation.dataHashes[0],
          attestation.plainJsonResponses[0],
          attestation.id,
          l2TokenAddress,
          l2BridgeAddress,
          new Fr(L1_CHAIN_ID),
          l1RecipientEthAddress,
          EthAddress.fromString(PORTAL_ADDRESS),
        )

        const sponsoredFPCInstance = await getSponsoredFPCInstance()

        console.log("registering sponsored fpc contract...")
        await wallet.pxe.registerContract({
          instance: sponsoredFPCInstance,
          artifact: SponsoredFPCContractArtifact,
        })

        const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

        const sim = await interaction.simulate({
          from: accountAddress,
          authWitnesses: [authwit],
          fee: { paymentMethod: sponsoredFeePaymentMethod },
          scopes: [paylinkAddress, accountAddress],
        })
        console.log("sim", sim)

        const claimReceipt = await interaction.send({
          from: accountAddress,
          authWitnesses: [authwit],
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        })

        const claimBlockNumber = claimReceipt.blockNumber!

        setState((prev) => ({ ...prev, step: "withdrawing" }))

        const withdrawJob = await postWithdraw({
          blockNumber: claimBlockNumber,
          amount: parsedData.amount,
          recipient: l1Recipient,
        })

        const result = await pollWithdrawJob(withdrawJob.jobId)

        setState({
          step: "done",
          amount: parsedData.amount,
          withdrawResult: result.result,
        })
      } catch (err) {
        setState((prev) => ({
          ...prev,
          step: "error",
          error: err instanceof Error ? err.message : String(err),
        }))
      }
    },
    [],
  )

  const reset = useCallback(() => {
    ctxRef.current = null
    setNonce(null)
    setPaylinkType(null)
    setState({ step: "idle" })
  }, [])

  return { state, parseUrl, nonce, paylinkType, submitEmailClaim, submitTwitterClaim, reset }
}
