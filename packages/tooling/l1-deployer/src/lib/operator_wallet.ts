import { SchnorrAccountContract, SchnorrInitializerlessAccountContract } from '@aztec-labs/accounts-6.0.0/schnorr';
import type { Fq } from '@aztec-labs/aztec.js/fields';
import { EmbeddedWallet } from '@aztec-labs/wallets/embedded';

/**
 * An EmbeddedWallet whose Schnorr accounts use the @aztec-labs/accounts 6.0.0 classes. The operator accounts were
 * created at 6.0.0, and a later release's classes give the same keys other addresses.
 */
export class OperatorWallet extends EmbeddedWallet {
  constructor(...[pxe, node, walletDB, accountContracts, log]: ConstructorParameters<typeof EmbeddedWallet>) {
    super(
      pxe,
      node,
      walletDB,
      Object.assign(Object.create(accountContracts), {
        getSchnorrAccountContract: (key: Fq) => Promise.resolve(new SchnorrAccountContract(key)),
        getSchnorrInitializerlessAccountContract: (key: Fq) =>
          Promise.resolve(new SchnorrInitializerlessAccountContract(key)),
      }),
      log,
    );
  }
}
