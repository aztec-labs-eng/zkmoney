//! Serves the page's PXE calls over HTTP on 127.0.0.1, so the page in a desktop browser, or a node
//! script, drives the Rust PXE as the app does. Development only.
//!
//! `native-pxe-dev <config.json> [port]`. The config is a `NativePxeConfig` in camelCase JSON, with
//! `storeKey` as hex. Each request is a POST of `{ "method": ..., "args": [...] }` and the reply is
//! `{ "result": ... }` or `{ "error": "..." }`, as the app's bridge replies.

use std::sync::Arc;

use native_pxe::NativePxeConfig;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConfigJson {
    node_url: String,
    node_api_key: Option<String>,
    data_directory: Option<String>,
    store_key: Option<String>,
    artifacts_directory: String,
    crs_directory: Option<String>,
    crs_bundle_directory: Option<String>,
    #[serde(default)]
    prover_enabled: bool,
    l1_chain_id: u64,
    rollup_version: u64,
}

#[derive(Deserialize)]
struct Request {
    method: String,
    args: Value,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut argv = std::env::args().skip(1);
    let path = argv
        .next()
        .ok_or("usage: native-pxe-dev <config.json> [port]")?;
    let port: u16 = argv.next().map(|p| p.parse()).transpose()?.unwrap_or(8095);
    let config: ConfigJson = serde_json::from_str(&std::fs::read_to_string(path)?)?;
    let config = NativePxeConfig {
        node_url: config.node_url,
        node_api_key: config.node_api_key,
        data_directory: config.data_directory,
        store_key: config
            .store_key
            .map(|k| hex::decode(k.trim_start_matches("0x")))
            .transpose()?,
        artifacts_directory: config.artifacts_directory,
        crs_directory: config.crs_directory,
        crs_bundle_directory: config.crs_bundle_directory,
        prover_enabled: config.prover_enabled,
        l1_chain_id: config.l1_chain_id,
        rollup_version: config.rollup_version,
    };

    let runtime = Arc::new(
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .thread_stack_size(8 << 20)
            .build()?,
    );
    let pxe = Arc::new(runtime.block_on(native_pxe::open(config))?);
    let server = tiny_http::Server::http(("127.0.0.1", port))
        .map_err(|e| format!("cannot listen on {port}: {e}"))?;
    eprintln!("native-pxe-dev: serving on http://127.0.0.1:{port}");

    for mut request in server.incoming_requests() {
        let runtime = runtime.clone();
        let pxe = pxe.clone();
        std::thread::spawn(move || {
            let cors = [
                ("Access-Control-Allow-Origin", "*"),
                ("Access-Control-Allow-Headers", "content-type"),
                ("Access-Control-Allow-Methods", "POST, OPTIONS"),
            ];
            let respond = |request: tiny_http::Request, status: u16, body: String| {
                let mut response = tiny_http::Response::from_string(body).with_status_code(status);
                for (name, value) in cors
                    .iter()
                    .chain([("Content-Type", "application/json")].iter())
                {
                    if let Ok(header) =
                        tiny_http::Header::from_bytes(name.as_bytes(), value.as_bytes())
                    {
                        response.add_header(header);
                    }
                }
                let _ = request.respond(response);
            };
            if request.method() == &tiny_http::Method::Options {
                return respond(request, 204, String::new());
            }
            let mut body = String::new();
            if let Err(e) = request.as_reader().read_to_string(&mut body) {
                return respond(request, 400, json!({ "error": e.to_string() }).to_string());
            }
            let parsed: Request = match serde_json::from_str(&body) {
                Ok(parsed) => parsed,
                Err(e) => {
                    return respond(request, 400, json!({ "error": e.to_string() }).to_string());
                }
            };
            let args = match parsed.args {
                Value::String(text) => text,
                other => other.to_string(),
            };
            let started = std::time::Instant::now();
            let outcome = runtime.block_on(native_pxe::call(&pxe, &parsed.method, &args));
            eprintln!(
                "native-pxe-dev: {} {} in {} ms",
                parsed.method,
                if outcome.is_ok() { "ok" } else { "failed" },
                started.elapsed().as_millis()
            );
            match outcome {
                Ok(result) => respond(request, 200, format!("{{\"result\":{result}}}")),
                Err(e) => respond(request, 200, json!({ "error": e.to_string() }).to_string()),
            }
        });
    }
    Ok(())
}
