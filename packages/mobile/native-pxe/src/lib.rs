//! The aztec-rs PXE for the mobile app. The wallet page calls it in place of the TypeScript PXE
//! (internal-docs/mobile/native-pxe.md).
//!
//! [`open_native_pxe`] opens a PXE over the node the page booted on. [`NativePxe::call`] runs one of
//! the page's PXE calls: the TypeScript method's name, and its arguments and result in the JSON the
//! TypeScript schemas write and read.

uniffi::setup_scaffolding!();

mod codec;
mod open;
mod runtime;

use std::sync::Arc;

use aztec_pxe::pxe::Pxe;

pub use codec::{CallError, call};
pub use open::{NativePxeConfig, OpenError, open};

/// Why a call failed. `reason` is the PXE's own message, which the page throws as the TypeScript PXE
/// would.
#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum NativePxeError {
    #[error("{reason}")]
    Failed { reason: String },
}

impl NativePxeError {
    fn failed(reason: impl ToString) -> Self {
        Self::Failed {
            reason: reason.to_string(),
        }
    }
}

/// An open PXE.
#[derive(uniffi::Object)]
pub struct NativePxe {
    pxe: Arc<Pxe>,
}

/// Opens the PXE `config` names, with its store's files in `config.data_directory`.
#[uniffi::export]
pub async fn open_native_pxe(config: NativePxeConfig) -> Result<Arc<NativePxe>, NativePxeError> {
    runtime::run(async move {
        let pxe = open::open(config).await.map_err(NativePxeError::failed)?;
        Ok(Arc::new(NativePxe { pxe: Arc::new(pxe) }))
    })
    .await
}

#[uniffi::export]
impl NativePxe {
    /// Runs the PXE method `method` on `args`, a JSON array, and returns its result as JSON.
    pub async fn call(&self, method: String, args: String) -> Result<String, NativePxeError> {
        let pxe = self.pxe.clone();
        runtime::run(async move {
            codec::call(&pxe, &method, &args)
                .await
                .map_err(NativePxeError::failed)
        })
        .await
    }

    /// Stops the PXE's work and closes its store.
    pub async fn stop(&self) -> Result<(), NativePxeError> {
        let pxe = self.pxe.clone();
        runtime::run(async move { pxe.stop().await.map_err(NativePxeError::failed) }).await
    }
}
