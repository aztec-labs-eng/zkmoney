# @obsidion/auth-web

Static site served at `auth.zk.money` — the production WebAuthn Relying Party (RP) origin. Production passkeys are registered with `rpId = auth.zk.money` (`WEB_PASSKEY_RP_IDS.production` in `packages/core/src/constants/index.ts`), so this host must serve the file browsers fetch to validate related origins. The page itself is intentionally blank.

## `.well-known/webauthn`

`public/.well-known/webauthn` authorizes exactly three production origins to use `auth.zk.money`: `https://auth.zk.money`, `https://wallet.zk.money` and `https://launch.zk.money`. Staging and previews use `staging.zk.money` through the domain-suffix rule; this site has no staging deployment.

The approved static-sites publisher uploads the built document with `Content-Type: application/json` and `Cache-Control: public, max-age=0, must-revalidate`. CloudFront revalidates mutable content against the private, versioned S3 origin. The package build copies the committed public files into `dist/`; the publisher uploads them with the blank page and favicon. Terraform manages hosting infrastructure and destination facts only.

## `.well-known/apple-app-site-association`

`public/.well-known/apple-app-site-association` lets the iOS apps it lists under `webcredentials` (`<team ID>.<bundle ID>`) use passkeys for `auth.zk.money`: the keyboard prototype, `YL5MS3Z639.keyboard-app.proto.zk.money`, the mobile app prototype, `YL5MS3Z639.money.zk.mobile-proto`, and the mobile app's store build, `YL5MS3Z639.money.zk.mobile`. iOS fetches it through Apple's CDN, which needs HTTP 200 and `Content-Type: application/json` without redirects; the publisher sets the JSON content type explicitly because the file has no extension. The CDN caches it for up to a day. Staging's list is served by the staging apex (`iac/apex`).

## `.well-known/assetlinks.json`

`public/.well-known/assetlinks.json` lets the Android apps it lists use passkeys for `auth.zk.money`. Android's Credential Manager shows a domain's passkeys only to an app that the domain's Digital Asset Links file names under the relation `delegate_permission/common.get_login_creds`, by package name and the SHA-256 fingerprint of the key that signed the installed app. The file lists one app: the mobile app's store build, `money.zk.mobile`, with the SHA-256 fingerprints of the three keys Google Play signs it with (Play Console, App integrity, App signing). Play's quantum-ready hybrid signing uses one classical key, which Android 16 and lower check, and a second classical key and an ML-DSA key, which Android 17 and higher check. Play's help says to register all three, though the Digital Asset Links snippet in Play Console lists only the first. None of them is the upload key: a store install is signed with Play's keys. Like the iOS file, an entry gives that app full passkey authority over every account on `auth.zk.money`, so list no other key without a reason. The statement names the app under both `delegate_permission/common.get_login_creds` and `delegate_permission/common.handle_all_urls`, as Google's credential sharing guide does: with `get_login_creds` alone, Google Play services refused the keyboard prototype's passkey requests on staging with `[50152] RP ID cannot be validated` (`iac/docs/web-wallet-hosting.md`). The app declares no link intent filters for `auth.zk.money`, so `handle_all_urls` opens no links here; app links for other hosts are served by those hosts.

Android fetches it over public HTTPS and needs HTTP 200 and `Content-Type: application/json` without redirects. The publisher uploads it with that type, which the upload takes from the `.json` extension, so unlike the two files above it needs no explicit content type. Check the live file with Google's verifier, which should list the statement with no errors: `https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://auth.zk.money&relation=delegate_permission/common.get_login_creds`. Staging's list is served by the staging apex (`iac/apex`).

## Hosting

`iac/static-sites` owns the production bucket, distribution, and publication facts. TLS uses the existing production wildcard certificate, whose renewal records remain owned by the app tier. `iac/accounts/prod/dns.tf` owns the `auth` CNAME and resolves its CloudFront target through the published SSM fact. Apply the whole static-sites root locally, bootstrap its content with the reviewed publisher under production SSO, verify the auth HTTPS endpoint, then apply the account-root role and DNS changes. Later releases use the approved content workflow. Neither operation changes the RP ID or approved origins.

Verify HTTP 200, JSON content type, the exact approved origins, and no redirects or authentication. Missing paths must remain errors. Physical-device passkey checks follow `docs/account/web-passkey-rps.md`. Restore a previous S3 object version for content rollback; retain the previous hosting deployment and recorded DNS target through cutover acceptance.

## Develop

```sh
pnpm dev      # serve locally
pnpm build    # emit dist/ (public/ copied to dist root)
```
