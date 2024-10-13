import { AccountWalletWithSecretKey } from "@aztec/aztec.js";
import { EcdsaP256ModuleContract } from "../../artifacts/EcdsaP256Module.js";
import { getKeyPairAndID } from "../../webauthn/webauthn.js";
import { EcdsaRAuthenticator } from "./EcdsaRAuthenticator.js";

export async function getEcdsaRAuthenticatorContract(
	deployer: AccountWalletWithSecretKey,
	name: string
): Promise<EcdsaRAuthenticator | undefined> {
	const ecdsaAuthenticatorContract = (
		await EcdsaP256ModuleContract.deploy(deployer).send().wait()
	).contract;
	console.log(
		"ecdsaAuthenticatorContract: ",
		ecdsaAuthenticatorContract.address
	);

	const keyPairResult = await getKeyPairAndID(name);
	if (!keyPairResult) {
		return;
	}

	return new EcdsaRAuthenticator(
		ecdsaAuthenticatorContract.address,
		keyPairResult.id,
		keyPairResult.pubkey
	);
}
