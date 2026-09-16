# Staging generation hosts

A desired deployment can use a persistent staging frontend at `https://wallet-gen-<generation>.staging.zk.money/`. The generation name has 1 to 24 lowercase letters, digits or hyphens, and starts with a letter or digit. Its files use the S3 prefix `generations/wallet-gen-<generation>/`. Preview cleanup and preview expiry rules do not select this prefix.

The generation host uses the preview authentication credential. Its bridge page and assets remain gated. Only GET and HEAD requests for the exact `/build-target.json` path bypass authentication. This document contains public build identity fields so the deployment caller can observe completion.

The publisher checks the staging account, bucket owner, distribution alias and default S3 origin before upload. It uploads the build files, reads back every expected file and compares the bytes, then uploads the completion stamp. A failed or corrupt readback prevents a new stamp. The caller must also observe the intended stamp at the exact public generation URL. S3 verification alone does not prove CloudFront delivery.

A generation publish does not change the canonical wallet prefix or roll the shared service proxy. It does not invalidate the shared preview distribution. The entrypoint and files without content hashes use `no-store`.

The deployment workflow serializes staging publication. Keep that serialization when calling the publisher. Retire the host prefix and its profile through an explicit generation retirement process. Generation hosts share the staging passkey relying party; a separate hostname does not create a separate passkey authority.
