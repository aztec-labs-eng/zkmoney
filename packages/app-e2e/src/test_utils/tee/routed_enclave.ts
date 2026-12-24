// The enclave that aztec-relay's Oxide client dials for a withdrawal's finalization signature: Oxide's enclave session
// behind an in-process URL. A portal deployed with `signer` registers the session's keys, so the client's attestation
// check passes.
import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import type { Buffer32 } from '@aztec-labs/foundation/buffer';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { LocalEnclave } from '@oxide/end-to-end/dest/src/test_utils/tee/local_enclave.js';
import type { P256PublicKey } from '@oxide/oxide-lib/encryption.js';
import { FrameReader, frame } from '@oxide/oxide-lib/framing.js';
import { PortalLink } from '@oxide/oxide-lib/types.js';
import { EnclaveSession, processFrame } from '@oxide/tee-enclave/rpc.js';
import { SignatureBudget } from '@oxide/tee-enclave/signature_budget.js';
import { LocalTeeSigner } from '@oxide/tee-enclave/signer.js';
import { createEnclaveKeyMaterial } from '@oxide/tee-enclave/worker_data.js';

import { randomBytes } from 'node:crypto';

import { routeOrigin } from '../../../../sdk/test/lightnode/fetchRoutes.js';

type Link = Parameters<typeof PortalLink.from>[0];

/** The session's signer with the session's encryption key, which a `LocalTeeSigner` reports as zero. */
class SessionSigner extends LocalTeeSigner {
  constructor(
    private readonly key: Buffer32,
    link: PortalLink,
    private readonly signatures: SignatureBudget,
    private readonly encryptionKey: P256PublicKey,
  ) {
    super(key, link, signatures);
  }

  override get encryptionPublicKey(): P256PublicKey {
    return this.encryptionKey;
  }

  override withPortalLink(link: Link): SessionSigner {
    return new SessionSigner(this.key, PortalLink.from(link), this.signatures, this.encryptionKey);
  }
}

export interface RoutedEnclave {
  /** Where the relayer's Oxide client posts its framed requests. No port serves it: this process's `fetch` does. */
  url: string;
  /** The enclave's keys, for `PortalFactory.deployPortal({ signer })`. */
  signer: LocalEnclave;
  stop(): void;
}

/** Starts an enclave session with fresh keys and routes a URL of this process to it. */
export async function startRoutedEnclave(): Promise<RoutedEnclave> {
  const material = await createEnclaveKeyMaterial({ attest: () => Promise.resolve(Buffer.alloc(1)) });
  const budget = SignatureBudget.create();
  const session = new EnclaveSession(material, budget);
  const origin = `http://enclave-${randomBytes(4).toString('hex')}.lightnode.invalid`;
  const stop = routeOrigin(origin, async request => {
    const [payload] = new FrameReader().push(Buffer.from(await request.arrayBuffer()));
    return new Response(new Uint8Array(frame(await processFrame(session, payload))));
  });
  // The portal factory links the signer to each portal it deploys.
  const unlinked = PortalLink.from({
    l1Portal: EthAddress.ZERO,
    l2Token: AztecAddress.ZERO,
    teeRegistry: EthAddress.ZERO,
  });
  const signer = new SessionSigner(material.signingKey, unlinked, budget, material.encryptionKeypair.publicKey);
  return { url: `${origin}/rpc`, signer: new LocalEnclave(signer, 0n), stop };
}
