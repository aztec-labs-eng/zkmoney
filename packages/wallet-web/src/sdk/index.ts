import {
	AccountWallet,
	AccountWalletWithSecretKey,
	AztecAddress,
	CompleteAddress,
	createPXEClient,
	Fr,
	GrumpkinScalar,
	NodeInfo,
	PXE,
} from "@aztec/aztec.js";
import { KernelAccountInterface } from "./kernel/KernelAccountInterface";
import { EcdsaKAuthenticator } from "./kernel/authenticators";
import { Salt } from "@aztec/aztec.js/account";
import { KernelAuthWitnessProviderInterface } from "./kernel/KernelAccountContract";
import { SchnorrAuthenticator } from "./kernel/authenticators/ShcnorrAuthenticator";

const ECDSA_K256_AUTHHENTICATOR_ADDRESS = AztecAddress.fromString(
	"0x21effd8ab30a9113a8394c8f0a399ff2946d56a3d31fabd56239eb511abb02a8"
);

const SCHNORR_AUTHHENTICATOR_ADDRESS = AztecAddress.fromString(
	"0x21effd8ab30a9113a8394c8f0a399ff2946d56a3d31fabd56239eb511abb02a8"
);

export class ObsidonWallet extends AccountWallet {
	constructor(
		pxe: PXE,
		account: KernelAccountInterface,
		private secretKey: Fr,
		public readonly salt?: Salt
	) {
		super(pxe, account);
	}

	/** Returns the encryption private key associated with this account. */
	public getSecretKey() {
		return this.secretKey;
	}
}

export class ObsidonWalletSDK {
	private pxe: PXE;

	constructor(_PXE_URL: string) {
		this.pxe = createPXEClient(_PXE_URL);
	}
	async connect() {}

	async disconnect() {}

	// TODO: address should better be aztec address instead of comp address.
	async getObsidonWallet(
		address: CompleteAddress,
		authProvider: KernelAuthWitnessProviderInterface
	): Promise<ObsidonWallet> {
		// if (!this.address) throw 'No connection with accounts';
		const nodeInfo = await this.pxe.getNodeInfo();

		const accountInterface = new KernelAccountInterface(
			authProvider,
			address,
			nodeInfo
		);

		return new ObsidonWallet(this.pxe, accountInterface, Fr.random());
	}

	async getObsidonWalletWithEcdsaKey(
		address: CompleteAddress,
		ecdsaK256PrivateKey: Buffer
	): Promise<ObsidonWallet> {
		const authProvider = new EcdsaKAuthenticator(
			ECDSA_K256_AUTHHENTICATOR_ADDRESS,
			ecdsaK256PrivateKey
		);
		return await this.getObsidonWallet(address, authProvider);
	}

	async getObsidonWalletWithSchnorrKey(
		address: CompleteAddress,
		schnorrPrivateKey: GrumpkinScalar
	): Promise<ObsidonWallet> {
		const authProvider = new SchnorrAuthenticator(
			SCHNORR_AUTHHENTICATOR_ADDRESS,
			schnorrPrivateKey
		);
		return await this.getObsidonWallet(address, authProvider);
	}

	async createObsidonWallet() {
		// TODO: deploy a new account
		// return await ObsidonWallet.init(this.pxe, address, nodeInfo);
	}
}
