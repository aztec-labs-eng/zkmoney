import { useState, useCallback, useRef } from "react"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { deriveKeys } from "@aztec/aztec.js/keys"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import type { AztecNode } from "@aztec/aztec.js/node"
import { Contract, getContractInstanceFromInstantiationParams } from "@aztec/aztec.js/contracts"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { AccountManager } from "@aztec/aztec.js/wallet"
import { SchnorrAccountContract } from "@aztec/accounts/schnorr"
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
  L1_CHAIN_ID,
  L2_BRIDGE_ADDRESS,
  L2_TOKEN_ADDRESS,
  PAYLINK_STORAGE_URL,
  PORTAL_ADDRESS,
} from "src/config/relayer"
import { ObsidionWallet } from "@obsidion/sdk"

// Artifact JSONs
import l1SendToEmailArtifactJson from "../../../aztec-contracts/src/artifacts/target/l1_send_to_email/l1_send_to_email-L1SendToEmail.json"
import tokenArtifactJson from "../../../aztec-contracts/src/artifacts/target/wonderland_token/token_contract-Token.json"
import bridgeArtifactJson from "../../../aztec-contracts/src/artifacts/target/token_bridge/obsidion_token_bridge-ObsidionTokenBridge.json"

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
  submitClaim: (l1Recipient: `0x${string}`, jwt: string) => Promise<void>
  reset: () => void
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useClaimPaylink(): UseClaimPaylinkReturn {
  const [state, setState] = useState<ClaimState>({ step: "idle" })
  const [nonce, setNonce] = useState<string | null>(null)

  const ctxRef = useRef<{
    parsedData: ParsedPaylinkData
    node: AztecNode
    wallet: ObsidionWallet
    accountAddress: AztecAddress
    noncePreimage: bigint
  } | null>(null)

  const parseUrl = useCallback(async (url: string) => {
    try {
      setState({ step: "parsing" })

      // 1. Decrypt the paylink URL
      const parsedData = await parsePaylinkUrl(url, PAYLINK_STORAGE_URL)

      // 2. Create Aztec node client + in-browser PXE
      const node = createAztecNodeClient(AZTEC_NODE_URL)
      const pxeConfig = getPXEConfig()
      pxeConfig.proverEnabled = false
      const l1Contracts = await node.getL1ContractAddresses()
      pxeConfig.dataDirectory = `pxe-claim-${l1Contracts.rollupAddress}`

      const wallet = await ObsidionWallet.create(node, pxeConfig)

      // 3. Create ephemeral Schnorr account (registered but not deployed)
      const claimerSecret = Fr.random()
      const sk = deriveMasterIncomingViewingSecretKey(claimerSecret)
      const accountContract = new SchnorrAccountContract(GrumpkinScalar.fromBuffer(sk.toBuffer()))
      const accountManager = await AccountManager.create(
        wallet,
        claimerSecret,
        accountContract,
        Fr.random(),
      )

      // Register the account contract on the PXE so it can execute txs from this address
      const instance = accountManager.getInstance()
      const artifact = await accountManager.getAccountContract().getContractArtifact()
      await wallet.registerContract(instance, artifact, accountManager.getSecretKey())

      const account = await accountManager.getAccount()
      await wallet.setAccounts([account])
      const accountAddress = account.getAddress()

      // 4. Register token, bridge, and paylink contracts on the ephemeral PXE
      const l2TokenAddress = AztecAddress.fromString(L2_TOKEN_ADDRESS)
      const l2BridgeAddress = AztecAddress.fromString(L2_BRIDGE_ADDRESS)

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

      // Register the paylink contract
      const l1SendToEmailArtifact = loadContractArtifact(
        l1SendToEmailArtifactJson as unknown as NoirCompiledContract,
      )
      const paylinkSecret = Fr.fromString(parsedData.secret)
      const commitment = Fr.fromString(parsedData.initHash)

      const paylinkInstance = await getContractInstanceFromInstantiationParams(
        l1SendToEmailArtifact,
        {
          constructorArgs: [
            BigInt(parsedData.amount),
            commitment,
            l2TokenAddress,
            AztecAddress.ZERO, // registryAddress
            BigInt(parsedData.fromClaimable ?? "0"),
            BigInt(parsedData.untilClaimable ?? Math.floor(Date.now() / 1000) + 86400),
          ],
          salt: new Fr(0n),
          publicKeys: (await deriveKeys(paylinkSecret)).publicKeys,
          deployer: l2BridgeAddress,
        },
      )
      await wallet.registerContract(paylinkInstance, l1SendToEmailArtifact, paylinkSecret)

      // 5. Compute nonce for Google Sign-In
      const noncePreimage = Fr.random().toBigInt()
      const oauthNonce = computeNonce(noncePreimage, accountAddress.toBigInt())
      setNonce(oauthNonce)

      ctxRef.current = {
        parsedData,
        node,
        wallet,
        accountAddress,
        noncePreimage,
      }

      setState({ step: "ready", amount: parsedData.amount })
    } catch (err) {
      setState({
        step: "error",
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }, [])

  const submitClaim = useCallback(async (l1Recipient: `0x${string}`, jwtCredential: string) => {
    const ctx = ctxRef.current
    if (!ctx) {
      setState({ step: "error", error: "No claim context" })
      return
    }

    try {
      setState((prev) => ({ ...prev, step: "claiming" }))

      const { parsedData, wallet, accountAddress, noncePreimage } = ctx
      const l2TokenAddress = AztecAddress.fromString(L2_TOKEN_ADDRESS)
      const l2BridgeAddress = AztecAddress.fromString(L2_BRIDGE_ADDRESS)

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
      const paylinkAddress = AztecAddress.fromString(
        // Recompute from the registered instance
        (
          await getContractInstanceFromInstantiationParams(l1SendToEmailArtifact, {
            constructorArgs: [
              BigInt(parsedData.amount),
              Fr.fromString(parsedData.initHash),
              l2TokenAddress,
              AztecAddress.ZERO,
              BigInt(parsedData.fromClaimable ?? "0"),
              BigInt(parsedData.untilClaimable ?? Math.floor(Date.now() / 1000) + 86400),
            ],
            salt: new Fr(0n),
            publicKeys: (await deriveKeys(paylinkSecret)).publicKeys,
            deployer: l2BridgeAddress,
          })
        ).address.toString(),
      )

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

      // 3. Call paylink.claim()
      const emailRegistryAddress = AztecAddress.ZERO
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

      const sim = await interaction.simulate({
        from: accountAddress,
        authWitnesses: [authwit],
        fee: { paymentMethod: new SponsoredFeePaymentMethod(accountAddress) },
      })
      console.log("sim", sim)

      const sponsoredFee = new SponsoredFeePaymentMethod(accountAddress)
      const claimReceipt = await interaction.send({
        from: accountAddress,
        authWitnesses: [authwit],
        fee: { paymentMethod: sponsoredFee },
      })

      const claimBlockNumber = claimReceipt.blockNumber!

      // 4. POST /withdraw to relayer
      setState((prev) => ({ ...prev, step: "withdrawing" }))

      const withdrawJob = await postWithdraw({
        blockNumber: claimBlockNumber,
        amount: parsedData.amount,
        recipient: l1Recipient,
      })

      // 5. Poll until done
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
  }, [])

  const reset = useCallback(() => {
    ctxRef.current = null
    setNonce(null)
    setState({ step: "idle" })
  }, [])

  return { state, parseUrl, nonce, submitClaim, reset }
}
