import {
  AccountWallet,
  AztecAddress,
  FieldsOf,
  TxReceipt,
} from "@aztec/aztec.js";
import { useState } from "react";
import { TokenService } from "src/backend";

// TODO:
// import acc token service
// and use calls from token service

export const useTokenAction = (tokenService: TokenService | undefined) => {
  const [sendTxHash, setTxHash] = useState<string | undefined>();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  console.log("error: ", error);

  // instantiates multisigService here...? or take it from useAccount?

  const validateAddress = (address: string): boolean => {
    try {
      AztecAddress.fromString(address);
      return true;
    } catch {
      return false;
    }
  };

  const validateAmount = (amount: number): boolean => {
    return Number.isInteger(amount) && amount > 0;
  };

  const sendToken = async (
    token: string,
    to: string,
    amount: number,
    pub: boolean
  ): Promise<FieldsOf<TxReceipt> | undefined> => {
    if (!tokenService) return;

    if (!validateAddress(to)) {
      setError("Invalid recipient address.");
      return;
    }

    if (!validateAmount(amount)) {
      setError("Amount must be a positive integer.");
      return;
    }

    try {
      setError(undefined);
      setTxHash(undefined);
      setIsLoading(true);

      const sentTx = await tokenService.sendToken(
        AztecAddress.fromString(to),
        token,
        amount,
        pub
      );

      console.log("sentTx: ", sentTx);

      setTxHash(sentTx.txHash.toString());
      return sentTx;
    } catch (err) {
      console.log("err: ", err);
      setError("Something went wrong");
    } finally {
      setIsLoading(false);
    }
  };

  const shieldToken = async (
    token: string,
    amount: number
  ): Promise<FieldsOf<TxReceipt> | undefined> => {
    if (!tokenService) return;

    if (!validateAmount(amount)) {
      setError("Amount must be a positive integer.");
      return;
    }

    try {
      setError(undefined);
      setTxHash(undefined);
      setIsLoading(true);

      // const tokenContract = await TokenContract.at(
      // 	AztecAddress.fromString(token),
      // 	wallet
      // );

      // const secret = Fr.random();
      // const secretHash = computeSecretHash(secret);

      // const sentTx = await tokenContract.methods
      // 	.shield(wallet.getAddress(), BigInt(amount), secretHash, 0)
      // 	.send()
      // 	.wait();

      const sentTx = await tokenService.shieldToken(token, amount);

      console.log("sentTx: ", sentTx);

      setTxHash(sentTx.txHash.toString());

      // TODO: redeem shield as temp solution
      // we are not sure if this step is needed in testnet.
      // apparently, aztec is trying to eliminate redeeming shields
      // const note = await addPendingShieldNoteToPXE(
      // 	wallet.getAddress(),
      // 	AztecAddress.fromString(token),
      // 	BigInt(amount),
      // 	secretHash,
      // 	sentTx.txHash
      // );

      // await redeemShieldWithTestAcc(note, secret);

      return sentTx;
    } catch (err: unknown) {
      console.log("err: ", err);
      setError("Something went wrong");
    } finally {
      setIsLoading(false);
    }
  };

  const unshieldToken = async (
    token: string,
    to: string,
    amount: number,
    sender?: AccountWallet
  ): Promise<FieldsOf<TxReceipt> | undefined> => {
    if (!tokenService) return;

    if (!validateAddress(to)) {
      setError("Invalid recipient address.");
      return;
    }

    if (!validateAmount(amount)) {
      setError("Amount must be a positive integer.");
      return;
    }

    try {
      setError(undefined);
      setTxHash(undefined);
      setIsLoading(true);

      // const tokenContract = await TokenContract.at(
      // 	AztecAddress.fromString(token),
      // 	wallet
      // );

      // const sentTx = tokenContract.methods
      // 	.unshield(
      // 		wallet.getAddress(),
      // 		AztecAddress.fromString(to),
      // 		BigInt(amount),
      // 		0
      // 	)
      // 	.send();

      // console.log("sentTx: ", sentTx);

      // const tx = await sentTx.wait();
      // console.log("sent");
      // setTxHash(tx.txHash.toString());

      const sentTx = await tokenService.unshieldToken(token, amount);
      setTxHash(sentTx.txHash.toString());
      return sentTx;
    } catch (err: unknown) {
      console.log("err: ", err);
      setError("Something went wrong");
    } finally {
      setIsLoading(false);
    }
  };

  return {
    sendTxHash,
    isLoading,
    error,
    setError,
    sendToken,
    shieldToken,
    unshieldToken,
  };
};
