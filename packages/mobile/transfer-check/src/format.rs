//! Notification wording, dollar formatting, and address truncation for `check_transfers`.

use serde_json::{json, Value};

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

/// `$1,234.57`, its cents rounded up so the payer never sends short, as wallet-features
/// `shareRequestAmount`.
pub(crate) fn dollars_up(atomic: u128, decimals: u32) -> String {
    let cents = match decimals {
        0..=2 => atomic.saturating_mul(10u128.pow(2 - decimals)),
        _ => 10u128
            .checked_pow(decimals - 2)
            .map_or(1, |cent| atomic.div_ceil(cent)),
    };
    let whole = (cents / 100).to_string();
    let mut grouped = String::new();
    for (i, digit) in whole.chars().enumerate() {
        if i > 0 && (whole.len() - i) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(digit);
    }
    format!("${grouped}.{:02}", cents % 100)
}

/// A contact's note without the direction controls that could reorder the text around it. Core
/// `plainText` also limits the marks on a letter.
pub(crate) fn note_text(note: &str) -> String {
    note.chars()
        .filter(|c| {
            !matches!(c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .collect()
}

/// `text` cut to `max` characters, with `...` in the middle.
pub(crate) fn truncate_middle(text: &str, max: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max {
        return text.to_string();
    }
    if max < 3 {
        return chars[..max].iter().collect();
    }
    let shown = max - 3;
    let head: String = chars[..(shown + 1) / 2].iter().collect();
    let tail: String = chars[chars.len() - shown / 2..].iter().collect();
    format!("{head}...{tail}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_amounts_and_senders_as_the_bell() {
        assert_eq!(dollars(2 * 10u128.pow(18), 18), "$2");
        assert_eq!(dollars(1_505 * 10u128.pow(15), 18), "$1.51");
        assert_eq!(dollars(4_750_000, 6), "$4.75");
        assert_eq!(dollars(15, 1), "$1.50");
        assert_eq!(dollars(42, 0), "$42");
        assert_eq!(dollars(u128::MAX, 18), "$340282366920938463463.37");
        assert_eq!(dollars_up(7 * 10u128.pow(18), 18), "$7.00");
        assert_eq!(dollars_up(1_234_567_891, 6), "$1,234.57");
        assert_eq!(dollars_up(1, 18), "$0.01");
        assert_eq!(dollars_up(42, 0), "$42.00");
        assert_eq!(note_text("Taxi\u{202e} home"), "Taxi home");
        assert_eq!(truncate_middle("0x0123456789abcdef", 15), "0x0123...abcdef");
        assert_eq!(truncate_middle("0x0123", 15), "0x0123");
        assert_eq!(truncate_middle("0x0123", 2), "0x");
    }
}
