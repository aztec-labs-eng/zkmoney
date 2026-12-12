// Runs the phone key's fixture (test/fixtures/phoneKeyAnswers.json) through the verifiers that
// test/phoneKey.test.ts can't call: the Noir account's `verify_webauthn_p256`, Oxide's
// `assert_valid_webauthn_signature`, and OxideAccount's user-op check on L1, which runs
// OpenZeppelin's WebAuthn. Each gets every answer with S folded, as the account's signer sends it,
// and refuses the Secure Enclave's high S unfolded. Needs nargo and forge on PATH, as
// `pnpm bootstrap` installs them, and the vendored Oxide. Writes only under the system's temp folder.
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..")
const account = join(root, "packages/contracts/contracts/alpha/alpha_account")
const oxideLib = join(root, "vendor/oxide/noir-projects/oxide_lib")
const solidity = join(root, "packages/l1-contracts/solidity")
const fixture = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../test/fixtures/phoneKeyAnswers.json"),
  ),
)

const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n
const word = (n) => n.toString(16).padStart(64, "0")

/** A DER signature's r and s, and s folded below half the order. */
function signature(der) {
  const bytes = Buffer.from(der, "hex")
  const rLength = bytes[3]
  const r = BigInt(`0x${bytes.subarray(4, 4 + rLength).toString("hex")}`)
  const sAt = 4 + rLength
  const s = BigInt(`0x${bytes.subarray(sAt + 2, sAt + 2 + bytes[sAt + 1]).toString("hex")}`)
  return { r, s, folded: s > N / 2n ? N - s : s }
}

const answers = fixture.vectors.flatMap((vector, i) =>
  Object.entries(vector.signatures).map(([form, der]) => ({
    name: `v${i}_${form}`,
    vector,
    ...signature(der),
  })),
)
const pubkey = Buffer.from(fixture.pubkey, "hex")

const noirBytes = (hex) => `[${[...Buffer.from(hex, "hex")].join(", ")}]`
const noirSignature = (r, s) => noirBytes(word(r) + word(s))

function noir(work) {
  const crate = join(work, "noir")
  mkdirSync(join(crate, "src"), { recursive: true })
  // The account's own dependency pins, so both verifiers build on what the account builds on.
  const pins = readFileSync(join(account, "Nargo.toml"), "utf8")
    .split("\n")
    .filter((line) => /^(sha256|base64) = /.test(line))
  writeFileSync(
    join(crate, "Nargo.toml"),
    [
      "[package]",
      'name = "phone_key_parity"',
      'type = "bin"',
      "",
      "[dependencies]",
      ...pins,
      `oxide_lib = { path = "${oxideLib}" }`,
      "",
    ].join("\n"),
  )
  copyFileSync(join(account, "src/webauthn.nr"), join(crate, "src/webauthn.nr"))
  const sizes = readFileSync(join(account, "src/authwit.nr"), "utf8")
    .split("\n")
    .filter((line) =>
      /^pub global (AUTHENTICATOR_DATA_LEN|MAX_CLIENT_DATA_JSON_LEN|CHALLENGE_LEN):/.test(line),
    )
  const tests = answers.map(({ name, vector, r, s, folded }) => {
    const cdjLength = vector.clientDataJSON.length / 2
    const inputs = `
    let x: [u8; 32] = ${noirBytes(fixture.pubkey.slice(0, 64))};
    let y: [u8; 32] = ${noirBytes(fixture.pubkey.slice(64))};
    let challenge: Field = 0x${vector.challenge};
    let authenticator_data: [u8; 37] = ${noirBytes(vector.authenticatorData)};
    let given: [u8; ${cdjLength}] = ${noirBytes(vector.clientDataJSON)};
    let mut client_data_json: [u8; 319] = [0; 319];
    for i in 0..${cdjLength} { client_data_json[i] = given[i]; }`
    const oxide = (sig) => `assert_valid_webauthn_signature(
        PasskeyPublicKey { x, y },
        challenge,
        WebAuthnAuth { authenticator_data, client_data_json, client_data_json_len: ${cdjLength}, signature: ${sig} },
    );`
    const alpha = (sig) =>
      `assert(webauthn::verify_webauthn_p256(x, y, challenge, authenticator_data, client_data_json, ${cdjLength}, ${sig}));`
    const out = [
      `#[test]\nfn ${name}_verifies() {${inputs}\n    ${alpha(
        noirSignature(r, folded),
      )}\n    ${oxide(noirSignature(r, folded))}\n}`,
    ]
    if (s !== folded)
      out.push(
        `#[test(should_fail)]\nfn ${name}_unfolded_fails_on_the_account() {${inputs}\n    ${alpha(
          noirSignature(r, s),
        )}\n}`,
        `#[test(should_fail_with = "invalid WebAuthn signature")]\nfn ${name}_unfolded_fails_on_oxide() {${inputs}\n    ${oxide(
          noirSignature(r, s),
        )}\n}`,
      )
    return out.join("\n\n")
  })
  writeFileSync(
    join(crate, "src/main.nr"),
    [
      "mod webauthn;",
      "mod authwit {",
      ...sizes.map((line) => `    ${line}`),
      "}",
      "use oxide_lib::account_address::PasskeyPublicKey;",
      "use oxide_lib::webauthn::{assert_valid_webauthn_signature, WebAuthnAuth};",
      "",
      "fn main() {}",
      "",
      ...tests,
      "",
    ].join("\n"),
  )
  execFileSync("nargo", ["test", "--silence-warnings"], { cwd: crate, stdio: "inherit" })
}

function forge(work) {
  const tests = answers.map(({ name, vector, r, s, folded }) => {
    const auth = (sig) => `abi.encode(
      bytes32(0x${word(r)}),
      bytes32(0x${word(sig)}),
      uint256(23),
      uint256(1),
      hex"${vector.authenticatorData}",
      string(hex"${vector.clientDataJSON}")
    )`
    const unfolded =
      s === folded
        ? ""
        : `
    assertEq(_validate(account, 1, ${auth(s)}, 0x${vector.challenge}), FAILED);`
    return `
  function test_${name}() public {
    OxideAccount account = _twoKeyAccount();
    assertEq(_validate(account, 1, ${auth(folded)}, 0x${vector.challenge}), SUCCESS);
    assertEq(_validate(account, 0, ${auth(folded)}, 0x${vector.challenge}), FAILED);
    assertEq(_validate(account, 1, ${auth(folded)}, bytes32(uint256(0x${
      vector.challenge
    }) ^ 1)), FAILED);${unfolded}
  }`
  })
  const dir = join(work, "forge")
  mkdirSync(dir)
  writeFileSync(
    join(dir, "PhoneKeyParity.t.sol"),
    `// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;
import {Test} from "forge-std/Test.sol";
import {ERC4337Utils} from "@openzeppelin/contracts/account/utils/draft-ERC4337Utils.sol";
import {PackedUserOperation} from "@openzeppelin/contracts/interfaces/draft-IERC4337.sol";
import {OxideAccount} from "@periphery/OxideAccount.sol";
import {OxideAccountFactory} from "@periphery/OxideAccountFactory.sol";

contract PhoneKeyParityTest is Test {
  address internal constant ENTRY_POINT = 0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108;
  uint256 internal constant SUCCESS = ERC4337Utils.SIG_VALIDATION_SUCCESS;
  uint256 internal constant FAILED = ERC4337Utils.SIG_VALIDATION_FAILED;

  /** An account whose first key is a passkey's and whose second is the phone key, as after a sign-up. */
  function _twoKeyAccount() internal returns (OxideAccount account) {
    account = OxideAccount(payable(new OxideAccountFactory().deploy(makeAddr("bootstrap"))));
    (uint256 x, uint256 y) = vm.publicKeyP256(uint256(keccak256("passkey")));
    vm.startPrank(ENTRY_POINT);
    account.addAuthKey(OxideAccount.R1Key(bytes32(x), bytes32(y)), hex"01");
    account.addAuthKey(OxideAccount.R1Key(bytes32(0x${fixture.pubkey.slice(
      0,
      64,
    )}), bytes32(0x${fixture.pubkey.slice(64)})), hex"02");
    vm.stopPrank();
  }

  function _validate(OxideAccount account, uint256 index, bytes memory auth, bytes32 hash) internal returns (uint256) {
    PackedUserOperation memory op;
    op.sender = address(account);
    op.signature = abi.encodePacked(bytes32(index), auth);
    vm.prank(ENTRY_POINT);
    return account.validateUserOp(op, hash, 0);
  }
${tests.join("\n")}
}
`,
  )
  // Only the test and what it imports build, into the temp folder, so the project's output stays.
  execFileSync("forge", ["test", "--match-path", join(dir, "*")], {
    cwd: solidity,
    stdio: "inherit",
    env: {
      ...process.env,
      FOUNDRY_TEST: dir,
      FOUNDRY_SRC: join(work, "no-src"),
      FOUNDRY_OUT: join(work, "out"),
      FOUNDRY_CACHE_PATH: join(work, "cache"),
    },
  })
}

if (pubkey.length !== 64) throw new Error("the fixture's key is not 64 bytes")
const work = mkdtempSync(join(tmpdir(), "phone-key-parity-"))
try {
  noir(work)
  forge(work)
} finally {
  rmSync(work, { recursive: true, force: true })
}
