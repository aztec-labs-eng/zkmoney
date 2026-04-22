import { BasePaylinkProcessor } from "./BasePaylinkProcessor.js";
import { DEFAULT_CONTRACTS } from "@obsidion/contracts";
import { ZKPassportHelper } from "../../../identity/ZkPassportHelper.js";
import { getDiscloseParameterCommitment } from "@zkpassport/utils";
import { OuterCircuitInputsHelper, } from "../../../identity/OuterCircuitInputsHelper.js";
import assert from "assert";
/**
 * Processor for name-based paylinks using zkPassport
 * Commits to the zkPassport parameter commitment (name hash)
 */
export class NamePaylinkProcessor extends BasePaylinkProcessor {
    // TODO: This could be an issue for double barel names and all that jazz
    /**
     * Compute name hash using zkPassport parameter commitment
     * @param input - Name commitment input (firstName and lastName)
     * @returns The name hash as Fr
     */
    async computeCommitmentHash(input) {
        // Validate input is an object with firstName and lastName
        assert(input && typeof input === "object" && !Array.isArray(input), "Name input must be an object");
        const nameInput = input;
        // Validate firstName and lastName are strings
        assert(typeof nameInput.firstName === "string", "firstName must be a string");
        assert(typeof nameInput.lastName === "string", "lastName must be a string");
        assert(nameInput.firstName.trim().length > 0, "firstName must not be empty");
        assert(nameInput.lastName.trim().length > 0, "lastName must not be empty");
        // Format name and calculate parameter commitment
        const nameData = ZKPassportHelper.formatName(nameInput.firstName, nameInput.lastName);
        const paramCommitment = await getDiscloseParameterCommitment(nameData.discloseMask, nameData.disclosedBytes);
        return paramCommitment;
    }
    /**
     * Get the paylinkZKPName contract name
     */
    getContractName() {
        return DEFAULT_CONTRACTS.paylinkZKPName;
    }
    /**
     * Get constructor arguments for paylinkZKPName contract (deposit initializer)
     * Token is hardcoded in the contract — not passed as a constructor arg.
     */
    getConstructorArgs(args) {
        return [
            args.amount,
            args.hash,
            args.from_claimable,
            args.until_claimable,
        ];
    }
    /**
     * Parse raw zkPassport proof bundle into OuterCircuitInputs for PaylinkZKPName.
     * @param proof - Raw proof bundle { proof_a, proof_b, proof_c, proof_d }
     */
    async prepareClaimInputs(proof) {
        const bundle = proof;
        const baseSubproofs = [bundle.proof_a, bundle.proof_b, bundle.proof_c];
        const disclosureProof = bundle.proof_d;
        return OuterCircuitInputsHelper.prepareOuterCircuitInputs(baseSubproofs, disclosureProof);
    }
}
//# sourceMappingURL=NamePaylinkProcessor.js.map