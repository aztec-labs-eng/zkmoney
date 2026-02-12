import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { AttestationFile, ParsedHashingData, parseHashingData } from "../../src/twitter/att_verifier_parsing/src";
import { setupTest } from "../utils";
import { AccountWithSecretKey } from "@aztec/aztec.js/account";
import { ContractName, ContractService, DEFAULT_CONTRACTS, ObsidionWalletTest } from "../../src";
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee";
import { Contract, ContractBase } from "@aztec/aztec.js/contracts";
import { TwitterTLSContract } from "../../src/artifacts/TwitterTLS";
import { attestation2 } from "./twitterTLSFixture";


const MAX_RESPONSE_NUM = 1;
const ALLOWED_URL = ["https://api.x.com"]
const GRUMPKIN_BATCH_SIZE = 253;


describe("Twitter ZK TLS", () => {
  let wallet: ObsidionWalletTest
  let deployerAccount: AccountWithSecretKey
  let senderAccount: AccountWithSecretKey
  let recipientAccount: AccountWithSecretKey
  let contractService: ContractService
  let paymentMethod: SponsoredFeePaymentMethod
  let twitterTLSContract: ContractBase
  let attestationData: ParsedHashingData

  beforeAll(async () => {
    const { wallet: _wallet, accounts: _accounts, contractService: _contractService, sponsoredFeePaymentMethod: _paymentMethod } = await setupTest()

    wallet = _wallet
    deployerAccount = _accounts[0]
    senderAccount = _accounts[1]
    recipientAccount = _accounts[2]
    contractService = _contractService
    paymentMethod = _paymentMethod

  })
    it("should verify the attestation", () => {

    const attestationDataa: AttestationFile = JSON.parse(JSON.stringify(attestation2));

    console.log(attestationDataa);

    attestationData = parseHashingData(attestationDataa, {
      maxResponseNum: MAX_RESPONSE_NUM,
      allowedUrls: ALLOWED_URL,
      grumpkinBatchSize: GRUMPKIN_BATCH_SIZE,
    });

    // console.log(attestationData);
  })

  it("should deploy the contract", async () => {

    const artifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.twitterTLS as ContractName,
    )

    twitterTLSContract = await Contract.deploy(
      wallet,
      artifact,
      [],
      "constructor"
    )
      .send({ from: deployerAccount.getAddress() }).deployed()

    const twitterTLSAddress = twitterTLSContract.address
    console.log("twitterTLSAddress: ", twitterTLSAddress.toString())
    expect(twitterTLSAddress).toBeDefined()

  })

  it("should verify the attestation", async () => {

    const contract = TwitterTLSContract.at(twitterTLSContract.address, twitterTLSContract.artifact, wallet)

    const interaction = contract.methods.verify_hash(
      attestationData.publicKeyX,
      attestationData.publicKeyY,
      attestationData.hash,
      attestationData.signature,
      attestationData.requestUrls[0],
      attestationData.allowedUrls[0],
      attestationData.dataHashes[0],
      attestationData.plainJsonResponses[0],
      attestationData.id,
    )

    const sim = await interaction.simulate({ from: senderAccount.getAddress() })
    console.log("sim: ", sim)

    const profileResult = await interaction.profile({
      from: senderAccount.getAddress(),
      profileMode: "gates",
      skipProofGeneration: true,
    })

    const executionNames = (await interaction.request()).calls.map((call) => call.name)
    console.log("Profile results:", profileResult.executionSteps, executionNames)

    const result = await interaction.send({ from: senderAccount.getAddress() }).wait()
    console.log("result: ", result)
    expect(result).toBeDefined()
  })
})
