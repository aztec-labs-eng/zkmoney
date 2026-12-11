//! The transfer-check CLI: `transfer-check <bundle.json> [--confirm]`. Prints the bundle's
//! `Transfer` events on stdout and a summary with its run time on stderr.

use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let bundle_path = args
        .get(1)
        .expect("usage: transfer-check <bundle.json> [--confirm]");
    let confirm = args.iter().any(|a| a == "--confirm");
    let started = Instant::now();
    let bundle = serde_json::from_slice(&std::fs::read(bundle_path).unwrap()).unwrap();
    let (events, s) = transfer_check::check(&bundle, confirm).unwrap_or_else(|e| panic!("{e}"));
    let elapsed = started.elapsed();
    println!("{}", serde_json::to_string_pretty(&events).unwrap());
    eprintln!(
        "transfer-check: {} tags, {} logs, {} non-Transfer messages dropped, {} Transfer events, {:?}",
        s.tags,
        s.logs,
        s.dropped,
        events.len(),
        elapsed
    );
}
