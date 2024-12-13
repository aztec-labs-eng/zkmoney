import { PXE } from "@aztec/circuit-types";
import { Fr, GasFees, GasSettings } from "@aztec/circuits.js";
import { AztecAddress } from "@aztec/circuits.js";
import { type FeeOptions } from "@aztec/aztec.js/entrypoint";
import {
  RpcRequestMap,
  WebAuthnService,
  AccountStorage,
  getKernelAccountWalletWithKey,
  WebauthnModuleContract,
  serde,
} from "src/backend";
import { getTestAccounts } from "src/utils";
import { FeeJuicePaymentMethod, NoFeePaymentMethod } from "@aztec/aztec.js";

export async function sendTransaction(
  pxe: PXE,
  accountStorage: AccountStorage,
  [requestParam]: Parameters<RpcRequestMap["aztec_sendTransaction"]>
) {
  console.log("sendTransaction...");
  const { SentTx } = await import("@aztec/aztec.js");

  const webAuthnModule = await getWebAuthnModule(pxe);
  const webAuthnService = new WebAuthnService(webAuthnModule, accountStorage);
  const webAuthnAuthenticator =
    await webAuthnService.getWebAuthnAuthenticator();
  if (!webAuthnAuthenticator) {
    throw new Error("WebAuthn authenticator not found");
  }

  const currIndex = accountStorage.getCurrentIndex();
  console.log("currIndex: ", currIndex);

  let encryptionKey = Fr.ZERO;

  if (currIndex !== null && currIndex !== undefined) {
    encryptionKey = Fr.fromString(
      accountStorage.getAccounts()[currIndex].signKeyConfig.webauthnData
        .credentialId
      // accountStorage.getAccounts()[currIndex].encKeyConfig.web3authKey
      //think this is the correct one, will have to check @porco
    );
  }

  console.log("encryptionKey: ", encryptionKey.toString());

  const account = await getKernelAccountWalletWithKey(
    pxe,
    encryptionKey,
    webAuthnAuthenticator,
    0
  );

  // TODO: show user what auth wits he signs
  const authWitRequests = await Promise.all(
    requestParam.authWitnesses.map((hash) => Fr.fromString(hash))
  );

  const calls = await Promise.all(
    requestParam.calls.map((x: any) => serde.FunctionCall.deserialize(x))
  );

  // approve auth witnesses
  for (const authWitRequest of authWitRequests) {
    await account.createAuthWit(authWitRequest);
  }

  // sign the tx
  const txRequest = await account.createTxExecutionRequest({
    calls: calls,
    fee: {
      paymentMethod: new NoFeePaymentMethod(),
      gasSettings: GasSettings.default({
        maxFeesPerGas: await account.getCurrentBaseFees(),
      }),
    },
  });

  const simulatedTx = await account.simulateTx(
    txRequest,
    true // simulatePublic
  );

  const tx = await account.proveTx(
    txRequest,
    simulatedTx.privateExecutionResult
  );

  const txHash = await new SentTx(
    account,
    account.sendTx(tx.toTx())
  ).getTxHash();
  const txHashStr = txHash.toString();
  console.log("txHashStr: ", txHashStr);
  return txHashStr;
}

const getWebAuthnModule = async (pxe: PXE) => {
  console.log("getWebAuthnModule...");
  const storedWebAuthnModule = localStorage.getItem("webauthn_module");
  console.log("storedWebAuthnModule: ", storedWebAuthnModule);

  const deployer = (await getTestAccounts(pxe))[0];

  if (storedWebAuthnModule) {
    try {
      const _webAuthnModule = await WebauthnModuleContract.at(
        AztecAddress.fromString(storedWebAuthnModule),
        deployer
      );
      return _webAuthnModule;
    } catch (error) {
      throw new Error("WebAuthn module not found");
    }
  } else {
    throw new Error("WebAuthn module not found in local storage");
  }
};
