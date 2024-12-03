/**
 * The `@aztec/accounts/ecdsa` export provides an ECDSA account contract implementation, that uses an ECDSA private key for authentication, and a Grumpkin key for encryption.
 * Consider using this account type when working with integrations with Ethereum wallets.
 *
 * @packageDocumentation
 */
import { AccountManager, type Salt } from "@aztec/aztec.js/account";
import { type AccountWallet, getWallet } from "@aztec/aztec.js/wallet";
import { type PXE } from "@aztec/circuit-types";
import { Fr, AztecAddress } from "@aztec/circuits.js";

import { KernelAccountContract } from "./KernelAccountContract.js";
import { KernelAccountContractArtifact } from "../contracts/KernelAccount.js";
import { KernelAccountWalletWithKey } from "./KernelAccountWalletWithKey.js";
import { KernelAccount } from "./KernelAccount.js";
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js";
import { WebauthnAuthenticator } from "./authenticators/WebAuthnAuthenticator.js";
export { KernelAccountContractArtifact };
export * from "./KernelAccountWalletWithKey.js";
export * from "./KernelAccount.js";
export * from "./authenticators";

/**
 * Creates an Account that relies on an ECDSA signing key for authentication.
 * @param pxe - An PXE server instance.
 * @param secretKey - Secret key used to derive all the keystore keys.
 * @param signingPrivateKey - Secp256k1 key used for signing transactions.
 * @param salt - Deployment salt.
 */
export async function getKernelAccount(
  pxe: PXE,
  secretKey: Fr,
  authenticator: KernelAuthenticatorInterface,
  salt?: Salt
): Promise<AccountManager> {
  const nodeInfo = await pxe.getNodeInfo();
  const kernelAccountContract = new KernelAccountContract(authenticator, [
    secretKey,
    new Fr(nodeInfo.l1ChainId),
    new Fr(nodeInfo.protocolVersion),
  ]);
  return new AccountManager(pxe, secretKey, kernelAccountContract, salt);
}

/**
 * Gets a wallet for an already registered account using ECDSA signatures.
 * @param pxe - An PXE server instance.
 * @param address - Address for the account.
 * @param signingPrivateKey - ECDSA key used for signing transactions.
 * @returns A wallet for this account that can be used to interact with a contract instance.
 */

// TODO: this should somehow take KernelAccount...?
export async function getKernelWallet(
  pxe: PXE,
  address: AztecAddress,
  authenticator: KernelAuthenticatorInterface
): Promise<AccountWallet> {
  const nodeInfo = await pxe.getNodeInfo();
  return getWallet(
    pxe,
    address,
    new KernelAccountContract(authenticator, [
      new Fr(nodeInfo.l1ChainId),
      new Fr(nodeInfo.protocolVersion),
    ])
  );
}

export async function deployAndGetKernelAccountWallet(
  pxe: PXE,
  secretKey: Fr,
  authWitnessProvider: KernelAuthenticatorInterface,
  salt?: Salt
): Promise<KernelAccountWalletWithKey> {
  const accountManager = await getKernelAccount(
    pxe,
    secretKey,
    authWitnessProvider,
    salt
  );

  console.log("accountManager: ", accountManager.getAddress().toString());

  const _deployedAccount = accountManager.deploy();
  console.log("_deployedAccount: ", _deployedAccount);
  const deployedAccount = await _deployedAccount.wait();
  console.log(
    "deployedAccount: ",
    deployedAccount.wallet.getCompleteAddress().address.toString()
  );

  // return new KernelAccountWalletWithKey(
  // 	pxe,
  // 	new KernelAccount(
  // 		authWitnessProvider,
  // 		deployedAccount.wallet.getCompleteAddress(),
  // 		await pxe.getNodeInfo(),
  // 		secretKey,
  // 		false
  // 	),
  // 	secretKey,
  // 	accountManager.salt
  // );

  const kernelAccount = new KernelAccountWalletWithKey(
    pxe,
    new KernelAccount(
      authWitnessProvider,
      deployedAccount.wallet.getCompleteAddress(),
      await pxe.getNodeInfo(),
      secretKey,
      false
    ),
    secretKey,
    accountManager.salt
  );

  await kernelAccount.initialize();
  return kernelAccount;
}

export async function getKernelAccountWalletWithKey(
  pxe: PXE,
  secretKey: Fr,
  authWitnessProvider: KernelAuthenticatorInterface,
  salt?: Salt
): Promise<KernelAccountWalletWithKey> {
  const accountManager: AccountManager = await getKernelAccount(
    pxe,
    secretKey,
    authWitnessProvider,
    salt
  );

  console.log("secretKey: ", secretKey.toString());
  console.log(
    "accountManager address: ",
    accountManager.getAddress().toString()
  );

  console.log("salt: ", salt, accountManager.salt);

  return new KernelAccountWalletWithKey(
    pxe,
    new KernelAccount(
      authWitnessProvider,
      accountManager.getCompleteAddress(),
      await pxe.getNodeInfo(),
      secretKey
    ),
    secretKey,
    accountManager.salt
  );
}

export async function computeAztecAddress(
	pxe: PXE,
	secretKey: Fr,
	salt?: Salt
) {
	const dummyAuthenticator = new WebauthnAuthenticator(
		AztecAddress.ZERO,
		"credentialId",
		Buffer.from("")
	);

	const accountManager: AccountManager = await getKernelAccount(
		pxe,
		secretKey,
		dummyAuthenticator,
		salt
	);

	console.log(
		"accountManager address in computeAztecAddress: ",
		accountManager.getAddress().toString()
	);

	return accountManager.getAddress();
}
