//! Notification wording, dollar formatting, and sender-tag TLV parsing for `check_transfers`.

use serde_json::{json, Value};

use crate::field::{fr_be, Fr};

/// An event the app posts: the bell's `template` with `{amount}` in dollars and `{from}` filled.
pub(crate) fn event(
    kind: &str,
    id: &str,
    template: &Value,
    amount: u128,
    decimals: u32,
    from: &str,
) -> Value {
    let description = template["description"]
        .as_str()
        .unwrap_or_else(|| panic!("bundle words for {kind}"))
        .replace("{amount}", &dollars(amount, decimals))
        .replace("{from}", from);
    json!({ "kind": kind, "id": id, "title": template["title"], "description": description })
}

/// `$12`, or `$12.35` rounded half up to cents (matches wallet-features `notificationText.ts`).
pub(crate) fn dollars(atomic: u128, decimals: u32) -> String {
    let Some(unit) = 10u128.checked_pow(decimals) else {
        return "$0".to_string();
    };
    if atomic % unit == 0 {
        return format!("${}", atomic / unit);
    }
    if decimals < 2 {
        let cents = atomic.saturating_mul(10u128.pow(2 - decimals));
        return format!("${}.{:02}", cents / 100, cents % 100);
    }
    let cent = unit / 100;
    let q = atomic / cent;
    let r = atomic % cent;
    let cents = q.saturating_add(u128::from(r >= cent.div_ceil(2)));
    format!("${}.{:02}", cents / 100, cents % 100)
}

/// `text` cut to `max` characters, with `...` in the middle.
pub(crate) fn truncate_middle(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let shown = max - 3;
    format!(
        "{}...{}",
        &text[..(shown + 1) / 2],
        &text[text.len() - shown / 2..]
    )
}

/// The tag the sender claims, as sdk `transferMeta.ts` reads it: entry type 3, at most 31 bytes of
/// `[a-z0-9_-]`.
pub(crate) fn sender_tag(meta: &[Fr]) -> Option<String> {
    entry(meta, 3).filter(|t| {
        t.len() <= 31
            && t.bytes()
                .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'))
    })
}

/// The first non-empty text entry of `kind` in sdk `transferMeta.ts`'s TLV stream: each meta
/// field's low 31 bytes, version 1.
fn entry(meta: &[Fr], kind: u8) -> Option<String> {
    let buf: Vec<u8> = meta.iter().flat_map(|f| fr_be(f)[1..].to_vec()).collect();
    if buf.first() != Some(&1) {
        return None;
    }
    let mut pos = 1;
    while pos + 1 < buf.len() && buf[pos] != 0 {
        let end = pos + 2 + buf[pos + 1] as usize;
        let value = buf.get(pos + 2..end)?;
        if buf[pos] == kind && !value.is_empty() {
            return String::from_utf8(value.to_vec()).ok();
        }
        pos = end;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use ark_ff::PrimeField;

    /// sdk `buildTransferMeta({ senderTag: "alice", memo: "hi" })`.
    #[test]
    fn reads_the_sender_tag() {
        let mut buf = vec![0u8; 7 * 31];
        buf[..12].copy_from_slice(&[1, 3, 5, b'a', b'l', b'i', b'c', b'e', 1, 2, b'h', b'i']);
        let meta: Vec<Fr> = buf.chunks(31).map(Fr::from_be_bytes_mod_order).collect();
        assert_eq!(sender_tag(&meta).as_deref(), Some("alice"));
        assert_eq!(entry(&meta, 1).as_deref(), Some("hi"));
        assert_eq!(sender_tag(&[Fr::from(0u64); 7]), None);
    }

    #[test]
    fn words_amounts_and_senders_as_the_bell() {
        assert_eq!(dollars(2 * 10u128.pow(18), 18), "$2");
        assert_eq!(dollars(1_505 * 10u128.pow(15), 18), "$1.51");
        assert_eq!(dollars(4_750_000, 6), "$4.75");
        assert_eq!(dollars(15, 1), "$1.50");
        assert_eq!(dollars(42, 0), "$42");
        assert_eq!(dollars(u128::MAX, 18), "$340282366920938463463.37");
        assert_eq!(truncate_middle("0x0123456789abcdef", 15), "0x0123...abcdef");
        assert_eq!(truncate_middle("0x0123", 15), "0x0123");
    }
}
