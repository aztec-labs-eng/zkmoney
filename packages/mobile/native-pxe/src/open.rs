//! Opens the PXE over the node, as the page's `ObsidionWallet.create` does for the TypeScript one.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use aztec_artifacts::Bundle;
use aztec_bb::BarretenbergOptions;
use aztec_foundation::json_rpc::client::{FetchError, FetchResponse, JsonRpcFetch, make_fetch};
use aztec_pxe::config::PxeConfig;
use aztec_pxe::entrypoints::{PxeCreationOptions, create_pxe};
use aztec_pxe::pxe::{Pxe, PxeError};
use aztec_stdlib::interfaces::{AztecNodeClientOptions, create_aztec_node_client};
use futures::future::BoxFuture;
use http::{HeaderMap, HeaderName, HeaderValue};
use serde_json::value::RawValue;
use zeroize::Zeroizing;

/// What the app knows when it opens the PXE.
#[derive(uniffi::Record)]
pub struct NativePxeConfig {
    /// The node the page booted on.
    pub node_url: String,
    /// Sent on every node request as `x-api-key`.
    pub node_api_key: Option<String>,
    /// Where the store's files go. Without one the store is in memory.
    pub data_directory: Option<String>,
    /// The 32-byte key the store is encrypted with. Without one it is in the clear.
    pub store_key: Option<Vec<u8>>,
    /// The artifact bundle: the client kernels and the protocol contracts (aztec-rs docs/artifacts.md).
    pub artifacts_directory: String,
    /// Where barretenberg keeps its CRS. Defaults to `CRS_PATH`, else `~/.bb-crs`.
    pub crs_directory: Option<String>,
    /// A CRS the app ships, which fills `crs_directory` on the first proof.
    pub crs_bundle_directory: Option<String>,
    /// Whether transactions get real proofs.
    pub prover_enabled: bool,
    /// The rollup's L1 chain id and version, which every transaction's context carries.
    pub l1_chain_id: u64,
    pub rollup_version: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    #[error("the node API key is not a header value")]
    InvalidApiKey,
    #[error("the store key must be 32 bytes, not {0}")]
    StoreKeyLength(usize),
    #[error(transparent)]
    Pxe(#[from] PxeError),
}

/// Opens the PXE. The wallet owns sync cadence, so the PXE never syncs on its own.
pub async fn open(config: NativePxeConfig) -> Result<Pxe, OpenError> {
    let retried = make_fetch([1, 2, 3].map(Duration::from_secs).to_vec(), false);
    let fetch: Arc<dyn JsonRpcFetch> = match &config.node_api_key {
        Some(key) => Arc::new(KeyedFetch {
            inner: Arc::new(retried),
            key: HeaderValue::from_str(key).map_err(|_| OpenError::InvalidApiKey)?,
        }),
        None => Arc::new(retried),
    };
    let node = create_aztec_node_client(
        config.node_url.clone(),
        AztecNodeClientOptions {
            fetch: Some(fetch),
            ..AztecNodeClientOptions::default()
        },
    );

    let mut pxe_config = PxeConfig::default();
    pxe_config.kernel_prover.prover_enabled = Some(config.prover_enabled);
    pxe_config.data_store.data_directory = config.data_directory.clone();
    pxe_config.chain.l1_chain_id = config.l1_chain_id;
    pxe_config.chain.rollup_version = config.rollup_version;
    pxe_config.block_synchronizer.auto_sync = false;
    pxe_config.contract_sync.concurrent_contract_sync_enabled = true;

    let mut options = PxeCreationOptions::new(Bundle::new(&config.artifacts_directory));
    options.prover_options = BarretenbergOptions {
        crs_path: config.crs_directory.map(PathBuf::from),
        crs_bundle_path: config.crs_bundle_directory.map(PathBuf::from),
        ..BarretenbergOptions::default()
    };
    if let Some(key) = config.store_key {
        if key.len() != 32 {
            return Err(OpenError::StoreKeyLength(key.len()));
        }
        options.encryption_key = Some(Zeroizing::new(key));
    }
    Ok(create_pxe(Arc::new(node), pxe_config, options).await?)
}

/// A transport that adds the node API key to every request.
struct KeyedFetch {
    inner: Arc<dyn JsonRpcFetch>,
    key: HeaderValue,
}

impl JsonRpcFetch for KeyedFetch {
    fn fetch<'a>(
        &'a self,
        host: &'a str,
        body: &'a RawValue,
        extra_headers: &'a HeaderMap,
        no_retry: Option<bool>,
    ) -> BoxFuture<'a, Result<FetchResponse, FetchError>> {
        let mut headers = extra_headers.clone();
        headers.insert(HeaderName::from_static("x-api-key"), self.key.clone());
        Box::pin(async move { self.inner.fetch(host, body, &headers, no_retry).await })
    }
}
