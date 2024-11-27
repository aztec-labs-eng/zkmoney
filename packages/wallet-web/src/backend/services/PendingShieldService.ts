import { getTestAccounts } from "src/utils/testAccounts";
import {
  AztecAddress,
  ExtendedNote,
  Fr,
  Note,
  PXE,
  TxHash,
  UniqueNote,
} from "@aztec/aztec.js";
import { TokenContract } from "@aztec/noir-contracts.js";

// WIP: First, should resolve bugs in redeeming pending shields
export class PendingShieldService {
  private pendingShields: { [key: string]: Fr[] } = {};

  constructor(private pxe: PXE) {
    this.loadPendingShieldsFromLocalStorage();
  }

  private loadPendingShieldsFromLocalStorage() {
    const storedPendingShields = localStorage.getItem("pendingShields");
    if (storedPendingShields) {
      this.pendingShields = JSON.parse(storedPendingShields);
    }
  }

  async getStoredPendingShields(tokenAddress: AztecAddress): Promise<Fr[]> {
    const tokenAddressString = tokenAddress.toString();
    return this.pendingShields[tokenAddressString] || [];
  }

  async getPendingShields(tokenAddress: AztecAddress): Promise<Note[]> {
    // const currentWallet = await this.accountService.getCurrentWallet();
    // const currentWallet = this.wallet;
    // if (!currentWallet) {
    // 	throw new Error("No wallet available. Please create an account first.");
    // }

    // await this.ensureCheatCodesInitialized();
    // if (this.cc) {
    // 	const notes = await this.cc.aztec.loadPrivate(
    // 		currentWallet.getAddress(),
    // 		tokenAddress,
    // 		TokenContract.storage.pending_shields.slot
    // 	);

    // 	return notes;
    // } else {
    // 	throw new Error("CheatCodes not initialized");
    // }
    return [];
  }

  async addPendingShieldNoteToPXE(
    recipient: AztecAddress,
    token: AztecAddress,
    amount: bigint,
    secretHash: Fr,
    txHash: TxHash
  ) {
    const note = new Note([new Fr(amount), secretHash]);
    const extendedNote = new ExtendedNote(
      note,
      recipient,
      token,
      TokenContract.storage.pending_shields.slot,
      TokenContract.notes.TransparentNote.id,
      txHash
    );

    console.log("extended note: ", extendedNote);

    await this.pxe.addNote(extendedNote);

    const incomingNotes: UniqueNote[] = await this.pxe.getIncomingNotes({
      txHash: txHash,
    });
    console.log("incoming notes: ", incomingNotes);

    const outgoingNotes: UniqueNote[] = await this.pxe.getOutgoingNotes({
      txHash: txHash,
    });
    console.log("outgoing notes: ", outgoingNotes);

    return extendedNote;
  }

  async updatePendingShieldsList(tokens: any[]) {
    const pendingShieldsData = await Promise.all(
      tokens.map(async (token) => {
        // const tokenAddress = await this.getTokenAddress(token);
        const tokenAddress = AztecAddress.fromString(token.address);
        const pendingShieldNotes = await this.getPendingShields(tokenAddress);
        return {
          token,
          pendingShieldNotes: pendingShieldNotes.map((note) => ({
            items: note.items,
            formattedAmount: this.formatAmount(note.items[0].toBigInt()),
          })),
        };
      })
    );

    const filteredPendingShieldsData = pendingShieldsData.filter(
      (data) => data.pendingShieldNotes.length > 0
    );

    // this.uiManager.updatePendingShieldsList(filteredPendingShieldsData);
  }

  formatAmount(amount: bigint): string {
    const amountFloat = Number(amount) / 1e9;
    return amountFloat.toFixed(9).replace(/\.?0+$/, "");
  }

  private async getNextNonce(tokenAddress: AztecAddress): Promise<number> {
    const pendingShields = await this.getPendingShields(tokenAddress);
    return pendingShields.length;
  }

  // TODO: derive secret like https://forum.aztec.network/t/management-of-secrets-for-token-redeem-shield/4923
  private async deriveShieldSecret(index: number): Promise<Fr> {
    // const currentWallet = await this.accountService.getCurrentWallet();
    // const privateKey = await this.accountService.getPrivateKey(
    // 	currentWallet!.getAddress().toString()
    // );
    // return computeSecretHash(new Fr(privateKey.toBigInt() + BigInt(index)));
    return Fr.ZERO;
  }
}

export async function redeemShieldWithTestAcc(note: ExtendedNote, secret: Fr) {
  const testAccount = (await getTestAccounts())[0];
  const tokenContract = await TokenContract.at(
    note.contractAddress,
    testAccount
  );

  console.log("Redeem amount", note.note.items[0].toString());

  try {
    const redeemTx = await tokenContract.methods
      .redeem_shield(note.owner, note.note.items[0], secret)
      .send()
      .wait();
    console.log("Redeemed shield", redeemTx);
  } catch (error) {
    console.error("Error redeeming shield:", error);
    throw error;
  }
}
