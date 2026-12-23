use std::collections::{HashMap, HashSet};

use ark_ff::{Field, PrimeField};
use ed25519_dalek::SigningKey;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::check::{check_with, L1Source, L2Source};
use crate::check_transfers;
use crate::decrypt;
use crate::event;
use crate::field::{self, fr_to_hex, scalar_hex, Fr};
use crate::l1::{self, L1Log};
use crate::node::Log;
use crate::requests;
use crate::tags;
use crate::transfer::Transfer;

#[test]
fn malformed_short_logs_return_none_without_panicking() {
    let selector = Fr::from(0x1234u64);
    let head = Fr::from(2u64) * Fr::from(2u64).pow([64]) + selector;
    assert!(event::decode(&[head], selector).is_none());
    let bad_head = Fr::from(1u64) * Fr::from(2u64).pow([128]) + head;
    assert!(event::decode(&[bad_head, Fr::from(1u64), Fr::from(2u64)], selector).is_none());
    assert!(decrypt::message(&[], scalar_hex("0x01"), Fr::from(1u64)).is_none());
    assert!(decrypt::message(&[Fr::from(3u64)], scalar_hex("0x01"), Fr::from(1u64)).is_none());
    assert_eq!(l1::hex_u128("0x00"), Some(0));
    assert_eq!(l1::hex_u128(""), None);
    assert_eq!(l1::hex_u128("0x"), None);
    assert_eq!(l1::hex_u128("0x0x1"), None);
    assert_eq!(
        l1::hex_u128("0xffffffffffffffffffffffffffffffff"),
        Some(u128::MAX)
    );
    assert_eq!(l1::hex_u128("0x100000000000000000000000000000000"), None);
}

#[test]
fn check_transfers_returns_check_error_and_computes_event_commitments() {
    let err = check_transfers("not json".to_string())
        .unwrap_err()
        .to_string();
    assert!(err.contains("bundle json"), "unexpected error: {err}");

    let selector = Fr::from(0x9abcu64);
    let randomness = Fr::from(0x5678u64);
    let token = Fr::from(0x1234u64);
    let head = Fr::from(2u64) * Fr::from(2u64).pow([64]) + selector;
    let mut msg = vec![
        head,
        randomness,
        Fr::from(10u64), // from
        Fr::from(20u64), // to
        Fr::from(30u64), // amount
    ];
    msg.extend([Fr::from(0u64); 7]);
    let transfer = Transfer::decode(&msg, selector).expect("valid transfer");
    let c1 = transfer.commitment(token, selector);
    let c2 = event::siloed_commitment(token, randomness, selector, &msg[2..]);
    assert_eq!(c1, c2);
    // Changing any field changes the commitment.
    let mut forged = msg.clone();
    forged[4] = Fr::from(31u64);
    let forged_transfer = Transfer::decode(&forged, selector).unwrap();
    assert_ne!(forged_transfer.commitment(token, selector), c1);
    // Extra trailing fields are rejected.
    let mut extra = msg;
    extra.push(Fr::from(1u64));
    assert!(Transfer::decode(&extra, selector).is_none());
}

struct FakeL2 {
    head: u64,
    logs_by_tag: HashMap<String, Vec<(u64, String, Vec<Fr>)>>,
    /// A read of these tags fails.
    down: HashSet<String>,
    nullifiers: HashSet<(String, Fr)>,
    ready_messages: HashSet<String>,
}

impl L2Source for FakeL2 {
    fn block_number(&self) -> u64 {
        self.head
    }

    fn logs_by_tags(&self, tags: &[String], from: u64, to: u64) -> Vec<Vec<Log>> {
        assert!(!tags.iter().any(|t| self.down.contains(t)), "node down");
        tags.iter()
            .map(|t| {
                self.logs_by_tag
                    .get(t)
                    .into_iter()
                    .flatten()
                    .filter(|(blk, _, _)| *blk >= from && *blk <= to)
                    .map(|(blk, tx_hash, fields)| Log {
                        tx_hash: tx_hash.clone(),
                        block: json!(blk),
                        fields: fields.clone(),
                    })
                    .collect()
            })
            .collect()
    }

    fn has_nullifier(&self, tx_hash: &str, nullifier: Fr) -> bool {
        self.nullifiers.contains(&(tx_hash.to_string(), nullifier))
    }

    fn message_ready(&self, key: &str) -> bool {
        self.ready_messages.contains(&key.to_lowercase())
    }
}

struct FakeL1 {
    head: u64,
    fail: bool,
    deposits: Vec<(u64, Value)>,
    releases: Vec<(u64, String)>,
}

impl L1Source for FakeL1 {
    fn block_number(&self) -> u64 {
        assert!(!self.fail, "simulated L1 outage");
        self.head
    }

    fn deposits(
        &self,
        _portals: &[String],
        _commitments: &[String],
        from: u64,
        to: u64,
    ) -> Vec<Value> {
        assert!(!self.fail, "simulated L1 outage");
        self.deposits
            .iter()
            .filter(|(blk, _)| *blk >= from && *blk <= to)
            .map(|(_, v)| v.clone())
            .collect()
    }

    fn releases(&self, _portals: &[String], ids: &[String], from: u64, to: u64) -> Vec<L1Log> {
        assert!(!self.fail, "simulated L1 outage");
        self.releases
            .iter()
            .filter(|(blk, id)| *blk >= from && *blk <= to && ids.contains(id))
            .map(|(blk, id)| L1Log {
                topics: vec!["0x00".into(), "0x00".into(), id.clone()],
                words: vec![],
                tx_hash: format!("0xrel{blk}"),
                block: *blk,
            })
            .collect()
    }
}

fn make_transfer_log_with_meta(
    token: Fr,
    selector: Fr,
    secret: Fr,
    index: u64,
    address_secret: field::GScalar,
    from_addr: Fr,
    to_addr: Fr,
    amount: u64,
    meta: [Fr; 7],
) -> (String, Vec<Fr>, Fr) {
    let eph_pk = field::point_from_x_positive(Fr::from(1u64)).expect("valid point");
    let randomness = Fr::from(0x5678u64 + index);
    let head = Fr::from(2u64) * Fr::from(2u64).pow([64]) + selector;
    let mut plain = vec![head, randomness, from_addr, to_addr, Fr::from(amount)];
    plain.extend(meta);
    let commitment = event::siloed_commitment(token, randomness, selector, &plain[2..]);
    let tag = tags::message(token, secret, index);
    let mut fields = vec![tag];
    fields.extend(decrypt::encrypt_for_test(
        &plain,
        address_secret,
        eph_pk,
        token,
    ));
    (fr_to_hex(&tag), fields, commitment)
}

fn make_transfer_log(
    token: Fr,
    selector: Fr,
    secret: Fr,
    index: u64,
    address_secret: field::GScalar,
    from_addr: Fr,
    to_addr: Fr,
    amount: u64,
) -> (String, Vec<Fr>, Fr) {
    make_transfer_log_with_meta(
        token,
        selector,
        secret,
        index,
        address_secret,
        from_addr,
        to_addr,
        amount,
        [Fr::from(0u64); 7],
    )
}

fn test_bundle(token: Fr, selector: Fr, recipient: Fr, sender_secret: Fr, from_addr: Fr) -> Value {
    json!({
        "nodeUrl": "http://unused",
        "tokenAddress": fr_to_hex(&token),
        "transferEventSelector": fr_to_hex(&selector),
        "recipient": fr_to_hex(&recipient),
        "addressSecret": "0x07",
        "decimals": 6,
        "fromBlock": 10,
        "senders": [{ "secret": fr_to_hex(&sender_secret), "next": 0 }],
        "names": { fr_to_hex(&from_addr): "@alice" },
        "notice": { "title": "Payment received", "description": "{amount} from {from}" },
        "l1Url": "http://unused-l1",
        "l1FromBlock": 100,
        "depositPortal": "0x1111111111111111111111111111111111111111",
        "portals": ["0x1111111111111111111111111111111111111111"],
        "sipaCommitments": ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
        "knownDepositKeys": ["0x0000000000000000000000000000000000000000000000000000000000000099"],
        "pendingDeposits": [],
        "withdrawals": [{
            "withdrawalId": "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "title": "Withdrawal complete",
            "description": "Your withdrawal arrived"
        }],
        "deposit": { "title": "Deposit complete", "description": "{amount} arrived" }
    })
}

#[test]
fn repeat_run_advances_cursors_and_skips_known_deposits() {
    let token = Fr::from(0x1234u64);
    let selector = Fr::from(0x9abcu64);
    let recipient = Fr::from(20u64);
    let sender_secret = Fr::from(0x42u64);
    let alice = Fr::from(10u64);
    let addr_secret = scalar_hex("0x07");

    let (tag0, fields0, comm0) = make_transfer_log(
        token,
        selector,
        sender_secret,
        0,
        addr_secret,
        alice,
        recipient,
        2_500_000,
    );
    let dep_new = "0x0000000000000000000000000000000000000000000000000000000000000001";
    let dep_claimed = "0x0000000000000000000000000000000000000000000000000000000000000099";
    let w_id = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    let mut l2 = FakeL2 {
        head: 15,
        logs_by_tag: HashMap::from([(tag0, vec![(12, "0xtx1".into(), fields0)])]),
        down: HashSet::new(),
        nullifiers: HashSet::from([("0xtx1".into(), comm0)]),
        ready_messages: HashSet::new(), // dep_new not ready on L2 yet
    };
    let mut l1 = FakeL1 {
        head: 110,
        fail: false,
        deposits: vec![
            (
                100,
                json!({ "messageKey": dep_claimed, "amount": "9000000" }),
            ),
            (105, json!({ "messageKey": dep_new, "amount": "5000000" })),
        ],
        releases: vec![],
    };

    // Run 1: transfer reports, dep_claimed is skipped via knownDepositKeys, dep_new waits in pendingDeposits.
    let out1: Value = serde_json::from_str(&check_with(
        test_bundle(token, selector, recipient, sender_secret, alice),
        &l2,
        Some(&l1),
    ))
    .unwrap();
    assert!(out1.get("l1Error").is_none());
    let events1 = out1["events"].as_array().unwrap();
    assert_eq!(events1.len(), 1);
    assert_eq!(events1[0]["kind"], "transfer");
    assert_eq!(events1[0]["description"], "$2.50 from @alice");

    let bundle1 = out1["bundle"].clone();
    assert_eq!(bundle1["fromBlock"], 16);
    assert_eq!(bundle1["senders"][0]["next"], 1);
    assert_eq!(bundle1["l1FromBlock"], 111);
    assert_eq!(bundle1["pendingDeposits"].as_array().unwrap().len(), 1);
    assert_eq!(bundle1["pendingDeposits"][0]["messageKey"], dep_new);
    assert_eq!(bundle1["withdrawals"].as_array().unwrap().len(), 1);

    // Run 2: feed returned bundle1 verbatim; dep_new is now ready and withdrawal releases.
    l2.head = 20;
    l2.ready_messages.insert(dep_new.into());
    l1.head = 120;
    l1.releases.push((115, w_id.into()));

    let out2: Value = serde_json::from_str(&check_with(bundle1, &l2, Some(&l1))).unwrap();
    let events2 = out2["events"].as_array().unwrap();
    assert_eq!(events2.len(), 2);
    assert_eq!(events2[0]["kind"], "deposit");
    assert_eq!(events2[0]["id"], dep_new);
    assert_eq!(events2[0]["description"], "$5 arrived");
    assert_eq!(events2[1]["kind"], "withdrawal");
    assert_eq!(events2[1]["id"], w_id);

    let bundle2 = out2["bundle"].clone();
    assert_eq!(bundle2["fromBlock"], 21);
    assert_eq!(bundle2["senders"][0]["next"], 1);
    assert_eq!(bundle2["l1FromBlock"], 121);
    assert!(bundle2["pendingDeposits"].as_array().unwrap().is_empty());
    assert!(bundle2["withdrawals"].as_array().unwrap().is_empty());
}

#[test]
fn l1_failure_preserves_l1_cursors_and_succeeds_on_retry() {
    let token = Fr::from(0x1234u64);
    let selector = Fr::from(0x9abcu64);
    let recipient = Fr::from(20u64);
    let sender_secret = Fr::from(0x42u64);
    let alice = Fr::from(10u64);
    let addr_secret = scalar_hex("0x07");

    let (tag0, fields0, comm0) = make_transfer_log(
        token,
        selector,
        sender_secret,
        0,
        addr_secret,
        alice,
        recipient,
        1_000_000,
    );
    let dep_new = "0x0000000000000000000000000000000000000000000000000000000000000002";
    let w_id = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    let l2 = FakeL2 {
        head: 15,
        logs_by_tag: HashMap::from([(tag0, vec![(12, "0xtx2".into(), fields0)])]),
        down: HashSet::new(),
        nullifiers: HashSet::from([("0xtx2".into(), comm0)]),
        ready_messages: HashSet::from([dep_new.into()]),
    };
    let mut l1 = FakeL1 {
        head: 110,
        fail: true,
        deposits: vec![(105, json!({ "messageKey": dep_new, "amount": "7000000" }))],
        releases: vec![(108, w_id.into())],
    };

    // Run 1: L1 fails, but L2 transfer still reports and L1 cursors stay untouched.
    let out1: Value = serde_json::from_str(&check_with(
        test_bundle(token, selector, recipient, sender_secret, alice),
        &l2,
        Some(&l1),
    ))
    .unwrap();
    assert!(out1["l1Error"]
        .as_str()
        .unwrap()
        .contains("simulated L1 outage"));
    assert_eq!(out1["events"].as_array().unwrap().len(), 1);
    assert_eq!(out1["events"][0]["kind"], "transfer");
    let bundle1 = out1["bundle"].clone();
    assert_eq!(bundle1["fromBlock"], 16);
    assert_eq!(bundle1["senders"][0]["next"], 1);
    assert_eq!(bundle1["l1FromBlock"], 100);
    assert_eq!(bundle1["withdrawals"].as_array().unwrap().len(), 1);

    // Run 2: L1 recovers; feeding bundle1 back in finds the deposit and withdrawal without duplicating the transfer.
    l1.fail = false;
    let out2: Value = serde_json::from_str(&check_with(bundle1, &l2, Some(&l1))).unwrap();
    assert!(out2.get("l1Error").is_none());
    let events2 = out2["events"].as_array().unwrap();
    assert_eq!(events2.len(), 2);
    assert_eq!(events2[0]["kind"], "deposit");
    assert_eq!(events2[0]["id"], dep_new);
    assert_eq!(events2[1]["kind"], "withdrawal");
    assert_eq!(events2[1]["id"], w_id);
    assert_eq!(out2["bundle"]["l1FromBlock"], 111);
    assert!(out2["bundle"]["withdrawals"].as_array().unwrap().is_empty());
}

#[test]
fn ignores_unverified_sender_tag_and_rejects_missing_nullifier() {
    let token = Fr::from(0x1234u64);
    let selector = Fr::from(0x9abcu64);
    let recipient = Fr::from(20u64);
    let sender_secret = Fr::from(0x42u64);
    let unknown_sender = Fr::from(0x99u64);
    let known_contact = Fr::from(10u64);
    let addr_secret = scalar_hex("0x07");

    // Pack an unverified "t:alice" metadata tag into meta[0] (matching the 31-byte field layout).
    let mut meta = [Fr::from(0u64); 7];
    let mut word = [0u8; 31];
    word[..7].copy_from_slice(b"t:alice");
    meta[0] = Fr::from_be_bytes_mod_order(&word);

    let (tag0, fields0, comm0) = make_transfer_log_with_meta(
        token,
        selector,
        sender_secret,
        0,
        addr_secret,
        unknown_sender,
        recipient,
        3_000_000,
        meta,
    );
    let (tag1, fields1, _comm1) = make_transfer_log(
        token,
        selector,
        sender_secret,
        1,
        addr_secret,
        known_contact,
        recipient,
        9_000_000,
    );

    // tag0 has a valid nullifier; tag1's commitment is omitted to simulate a forged log.
    let l2 = FakeL2 {
        head: 15,
        logs_by_tag: HashMap::from([
            (tag0, vec![(12, "0xtx_valid".into(), fields0)]),
            (tag1, vec![(13, "0xtx_forged".into(), fields1)]),
        ]),
        down: HashSet::new(),
        nullifiers: HashSet::from([("0xtx_valid".into(), comm0)]),
        ready_messages: HashSet::new(),
    };

    let out: Value = serde_json::from_str(&check_with(
        test_bundle(token, selector, recipient, sender_secret, known_contact),
        &l2,
        None,
    ))
    .unwrap();
    let events = out["events"].as_array().unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["id"], "0xtx_valid:0");
    let desc = events[0]["description"].as_str().unwrap();
    assert!(
        !desc.contains("alice"),
        "must not display unverified senderTag: {desc}"
    );
    assert_eq!(desc, "$3 from 0x0000...000099");
}

/// The posts of `requests.fixture.json`, which `mobile-engine/test/transferCheckRequests.test.ts`
/// seals with the sdk and opens with the wallet's reader.
fn requests_fixture(contact_tag: &str, token: &str) -> (Value, FakeL2) {
    let fixture: Value = serde_json::from_str(include_str!("requests.fixture.json")).unwrap();
    let mut logs_by_tag: HashMap<String, Vec<(u64, String, Vec<Fr>)>> = HashMap::new();
    for post in fixture["posts"].as_array().unwrap() {
        let block = post["block"].as_u64().unwrap();
        let fields = post["fields"].as_array().unwrap().iter();
        logs_by_tag
            .entry(post["tag"].as_str().unwrap().to_string())
            .or_default()
            .push((
                block,
                format!("0x{block}"),
                fields.map(|f| field::fr_hex(f.as_str().unwrap())).collect(),
            ));
    }
    let bundle = json!({
        "nodeUrl": "http://unused",
        "tokenAddress": token,
        "transferEventSelector": "0x01",
        "recipient": fixture["recipient"],
        "addressSecret": fixture["addressSecret"],
        "decimals": 6,
        // The transfers start past the posts: the requests keep their own first block.
        "fromBlock": 30,
        "senders": [],
        "names": {},
        "notice": { "title": "Payment received", "description": "{amount} from {from}" },
        "requests": {
            "boards": fixture["boards"],
            "networkId": fixture["networkId"].as_str().unwrap().to_uppercase().replace("0X", "0x"),
            "fromBlock": 1,
            "contacts": [
                { "address": fixture["contact"], "tag": contact_tag, "name": "Ann Lee", "next": 0 },
                { "address": fixture["payer"], "next": 0 }
            ],
            "claims": [share(4), share(5)],
            "declines": [asked_of(9, &fixture["payer"]), asked_of(8, &fixture["payer"])],
            "splits": { "tag": fixture["splitTag"], "locators": fixture["locators"] },
            "asked": "{name} asked for {amount}"
        }
    });
    let l2 = FakeL2 {
        head: 60,
        logs_by_tag,
        down: HashSet::new(),
        nullifiers: HashSet::new(),
        ready_messages: HashSet::new(),
    };
    (bundle, l2)
}

/// An open request to `payer` as the page writes it. The fixture holds two declines of request 9
/// from its payer, and one from the contact.
fn asked_of(id: u64, payer: &Value) -> Value {
    json!({
        "id": format!("0x{id:064x}"),
        "payer": payer,
        "title": "Bob declined your request",
        "description": format!("${id}")
    })
}

/// The tags of the fixture's split, whose share 1 is the account's.
fn split_tags(bundle: &Value) -> Vec<String> {
    let seed = Sha256::digest(SigningKey::from_bytes(&[1; 32]).verifying_key().as_bytes());
    let slot = requests::split_slot(seed[..16].try_into().unwrap());
    let locators = bundle["requests"]["splits"]["locators"].as_array().unwrap();
    locators
        .iter()
        .map(|l| {
            let locator = field::fr_hex(l.as_str().unwrap());
            fr_to_hex(&tags::siloed(locator, slot.tag))
        })
        .collect()
}

/// The ids of the account's two shares: of the split on chain, and of the one that is not.
fn share_ids() -> [String; 2] {
    let fixture: Value = serde_json::from_str(include_str!("requests.fixture.json")).unwrap();
    [0, 1].map(|i| fixture["shares"][i].as_str().unwrap().to_string())
}

fn run(bundle: &Value, l2: &FakeL2) -> Value {
    serde_json::from_str(&check_with(bundle.clone(), l2, None)).unwrap()
}

/// An open request as the page writes it. The fixture holds two reports on request 4.
fn share(id: u64) -> Value {
    json!({
        "id": format!("0x{id:064x}"),
        "title": format!("Cara says they paid ${id}"),
        "description": "Check it arrived.",
        "byMethod": { "1": "By cash.", "2": "By bank transfer." }
    })
}

fn events_of<'a>(out: &'a Value, kind: &str) -> Vec<&'a Value> {
    let events = out["events"].as_array().unwrap().iter();
    events.filter(|e| e["kind"] == kind).collect()
}

const REQUESTS_TOKEN: &str = "0x1212121212121212121212121212121212121212121212121212121212121212";

#[test]
fn reports_a_contacts_requests_once_and_no_strangers() {
    let (bundle, l2) = requests_fixture("ann", REQUESTS_TOKEN);
    let out: Value = serde_json::from_str(&check_with(bundle, &l2, None)).unwrap();
    // Once though the first is posted twice, and not the stranger's under the contact's tag.
    assert_eq!(
        json!(events_of(&out, "request")),
        json!([
            {
                "kind": "request",
                "id": format!("0x{:064x}", 2),
                "title": "Ann Lee asked for $12.35",
                "description": "Dinner"
            },
            {
                "kind": "request",
                "id": format!("0x{:064x}", 1),
                "title": "Ann Lee asked for $5.00",
                "description": ""
            },
            {
                "kind": "request",
                "id": share_ids()[0],
                "title": "Ann Lee asked for $7.25",
                "description": "Cabin"
            }
        ])
    );
    let next = &out["bundle"]["requests"];
    assert_eq!(next["contacts"][0]["next"], 4);
    assert_eq!(next["fromBlock"], 61);
    let again: Value = serde_json::from_str(&check_with(out["bundle"].clone(), &l2, None)).unwrap();
    assert_eq!(again["events"], json!([]));
}

#[test]
fn reports_a_requests_claim_once_by_the_first_method() {
    let (bundle, l2) = requests_fixture("ann", REQUESTS_TOKEN);
    let out: Value = serde_json::from_str(&check_with(bundle, &l2, None)).unwrap();
    assert_eq!(
        json!(events_of(&out, "claimedPaid")),
        json!([{
            "kind": "claimedPaid",
            "id": format!("claimed-paid:0x{:064x}", 4),
            "title": "Cara says they paid $4",
            "description": "By bank transfer."
        }])
    );
    // The second report on request 4 finds it gone, and request 5 still waits.
    assert_eq!(out["bundle"]["requests"]["claims"], json!([share(5)]));
}

#[test]
fn words_a_claim_by_a_method_the_page_did_not_list() {
    let (mut bundle, l2) = requests_fixture("ann", REQUESTS_TOKEN);
    bundle["requests"]["claims"][0]["byMethod"] = json!({});
    let out: Value = serde_json::from_str(&check_with(bundle, &l2, None)).unwrap();
    assert_eq!(
        events_of(&out, "claimedPaid")[0]["description"],
        "Check it arrived."
    );
}

#[test]
fn a_failed_claim_read_leaves_the_requests() {
    let (mut bundle, l2) = requests_fixture("ann", REQUESTS_TOKEN);
    bundle["requests"]["claims"][0]["id"] = json!("not hex");
    let claims = bundle["requests"]["claims"].clone();
    let out: Value = serde_json::from_str(&check_with(bundle, &l2, None)).unwrap();
    assert!(out["requestsError"].is_string());
    assert_eq!(events_of(&out, "request").len(), 3);
    assert_eq!(out["bundle"]["requests"]["fromBlock"], 61);
    assert_eq!(out["bundle"]["requests"]["claims"], claims);
}

#[test]
fn stays_quiet_about_a_request_the_app_holds() {
    let (mut bundle, l2) = requests_fixture("ann", REQUESTS_TOKEN);
    bundle["requests"]["known"] = json!([format!("0x{:064x}", 1), share_ids()[0]]);
    let out: Value = serde_json::from_str(&check_with(bundle, &l2, None)).unwrap();
    let events = events_of(&out, "request");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["id"], json!(format!("0x{:064x}", 2)));
}

#[test]
fn a_failed_request_read_leaves_the_rest_of_the_run() {
    let (mut bundle, l2) = requests_fixture("ann", REQUESTS_TOKEN);
    bundle["requests"]["contacts"][0]["address"] = json!("not hex");
    let mut requests = bundle["requests"].clone();
    let out: Value = serde_json::from_str(&check_with(bundle, &l2, None)).unwrap();
    assert!(out["requestsError"].is_string());
    // The reports and the splits are reads of their own.
    requests["claims"] = json!([share(5)]);
    requests["known"] = json!([]);
    requests["shares"] = json!([]);
    assert_eq!(out["bundle"]["requests"], requests);
    assert_eq!(out["bundle"]["fromBlock"], 61);
}

#[test]
fn drops_requests_under_another_tag_or_in_another_token() {
    for (tag, token) in [("bob", REQUESTS_TOKEN), ("ann", "0x01")] {
        let (bundle, l2) = requests_fixture(tag, token);
        let out: Value = serde_json::from_str(&check_with(bundle, &l2, None)).unwrap();
        assert!(events_of(&out, "request").is_empty(), "{tag} {token}");
    }
}

#[test]
fn reports_a_decline_once_and_only_from_the_requests_payer() {
    let (mut bundle, l2) = requests_fixture("ann", REQUESTS_TOKEN);
    let payer = bundle["requests"]["contacts"][1]["address"].clone();
    let out = run(&bundle, &l2);
    assert_eq!(
        json!(events_of(&out, "requestDeclined")),
        json!([{
            "kind": "requestDeclined",
            "id": format!("request-declined:0x{:064x}", 9),
            "title": "Bob declined your request",
            "description": "$9"
        }])
    );
    // Request 8 still waits.
    assert_eq!(
        out["bundle"]["requests"]["declines"],
        json!([asked_of(8, &payer)])
    );
    // With only the contact's decline left, which is not the payer's, nothing reports.
    bundle["requests"]["contacts"].as_array_mut().unwrap().pop();
    let out = run(&bundle, &l2);
    assert!(events_of(&out, "requestDeclined").is_empty());
    assert_eq!(
        out["bundle"]["requests"]["declines"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn tries_a_share_again_until_its_split_can_be_read() {
    let (bundle, mut l2) = requests_fixture("ann", REQUESTS_TOKEN);
    let [on_chain, other] = share_ids();
    let waiting = |out: &Value| -> Vec<String> {
        let shares = out["bundle"]["requests"]["shares"]
            .as_array()
            .unwrap()
            .iter();
        shares
            .map(|s| s["id"].as_str().unwrap().to_string())
            .collect()
    };
    // The node fails on the split alone: the requests, the decline and the report still arrive.
    l2.down = split_tags(&bundle).into_iter().collect();
    let failed = run(&bundle, &l2);
    assert!(failed["requestsError"].is_string());
    assert_eq!(failed["events"].as_array().unwrap().len(), 4);
    assert_eq!(waiting(&failed), [on_chain.clone(), other.clone()]);
    // The next run starts past the shares' posts, and reads the split.
    l2.down.clear();
    l2.head += 1;
    let out = run(&failed["bundle"], &l2);
    assert_eq!(events_of(&out, "request").len(), 1);
    assert_eq!(out["events"][0]["id"], json!(on_chain));
    // The split that is not on chain keeps its share waiting.
    assert_eq!(waiting(&out), [other]);
    l2.head += 1;
    assert_eq!(run(&out["bundle"], &l2)["events"], json!([]));
}

#[test]
fn drops_a_share_that_is_not_the_accounts_or_the_senders() {
    let id = json!(share_ids()[0]);
    let asked = |bundle: &Value, l2: &FakeL2| {
        let out = run(bundle, l2);
        events_of(&out, "request").iter().any(|e| e["id"] == id)
    };
    let (bundle, l2) = requests_fixture("ann", REQUESTS_TOKEN);
    assert!(asked(&bundle, &l2));
    let mut others = bundle.clone();
    others["requests"]["splits"]["tag"] = json!("bob");
    assert!(!asked(&others, &l2));
    // A page that opens no splits.
    let mut without = bundle.clone();
    without["requests"]
        .as_object_mut()
        .unwrap()
        .remove("splits");
    assert!(!asked(&without, &l2));
    // A share another contact sends of a split that is not theirs, under the split's own tag.
    let mut stolen = bundle.clone();
    let bob = bundle["requests"]["contacts"][1]["address"].clone();
    stolen["requests"]["fromBlock"] = json!(59);
    stolen["requests"]["contacts"][1]["tag"] = json!("ann");
    stolen["requests"]["shares"] = run(
        &{
            let mut b = bundle.clone();
            b["requests"]["splits"]["locators"] = json!([]);
            b
        },
        &l2,
    )["bundle"]["requests"]["shares"]
        .clone();
    assert!(asked(&stolen, &l2));
    stolen["requests"]["shares"][0]["from"] = bob;
    assert!(!asked(&stolen, &l2));
}

#[test]
fn reads_a_records_newest_complete_version() {
    let part = |version: u8, publish: u8, index: u8, count: u8, data: &str| {
        let mut bytes = vec![0, 0, 0, version, 0, 0, 0, publish, index, count];
        bytes.extend_from_slice(data.as_bytes());
        bytes
    };
    let read = |parts: &[(u64, Vec<u8>)]| {
        requests::latest_record(parts).map(|r| String::from_utf8(r).unwrap())
    };
    let old = (9, part(1, 1, 0, 1, "old"));
    let halves = [(5, part(2, 1, 1, 2, "w")), (5, part(2, 1, 0, 2, "ne"))];
    assert_eq!(read(&[]), None);
    assert_eq!(read(&halves[..1]), None);
    // A later copy of an older version, and half of a newer one, replace nothing.
    assert_eq!(read(&[halves[0].clone(), old.clone()]).unwrap(), "old");
    let all = [
        halves[0].clone(),
        halves[1].clone(),
        old,
        (9, part(3, 1, 0, 2, "no")),
    ];
    assert_eq!(read(&all).unwrap(), "new");
    // The later publish wins a tied version.
    let tie = [(7, part(2, 0, 0, 1, "late")), (6, part(2, 9, 0, 1, "soon"))];
    assert_eq!(read(&tie).unwrap(), "late");
    assert_eq!(read(&[(1, part(0, 1, 0, 1, "zero"))]), None);
}

#[test]
fn reads_no_message_that_was_changed() {
    let (bundle, l2) = requests_fixture("ann", REQUESTS_TOKEN);
    let secret = scalar_hex(bundle["addressSecret"].as_str().unwrap());
    let recipient = field::fr_hex(bundle["recipient"].as_str().unwrap());
    let contact = field::fr_hex(
        bundle["requests"]["contacts"][0]["address"]
            .as_str()
            .unwrap(),
    );
    let mut slots = requests::pair_slots(secret, recipient, contact, 0..4).unwrap();
    slots.push(requests::answer_slot(Fr::from(4u64)));
    slots.push(requests::split_slot(
        Sha256::digest(SigningKey::from_bytes(&[1; 32]).verifying_key().as_bytes())[..16]
            .try_into()
            .unwrap(),
    ));
    for (block, _, fields) in l2.logs_by_tag.values().flatten() {
        let payload = &fields[1..];
        let open = |p: &[Fr]| {
            slots
                .iter()
                .find_map(|slot| requests::open_slot(slot, p))
                .or_else(|| requests::open_first(secret, p).map(|(_, message)| message))
        };
        let message = open(payload).unwrap_or_else(|| panic!("post at {block}"));
        for i in 0..payload.len() {
            let mut changed = payload.to_vec();
            changed[i] += Fr::from(1u64);
            // The padding after a short message is not signed, and nothing reads it.
            assert!(
                open(&changed).is_none_or(|m| m == message),
                "post at {block}, field {i}"
            );
        }
        assert!(open(&payload[..3]).is_none());
    }
}
