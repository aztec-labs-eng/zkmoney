//! The page's PXE calls. Each is the TypeScript PXE method of the same name. Its arguments come as a
//! JSON array and its result goes back as JSON, in the forms the TypeScript schemas write and read:
//! `jsonStringify` on the page's side, aztec-rs's serde on this side. A contract artifact travels as
//! the text `contractArtifactToBuffer` writes, and a note as the hex of `NoteDao.toBuffer`.

use aztec_foundation::curves::bn254::{Fq, Fr};
use aztec_foundation::curves::grumpkin::Point;
use aztec_foundation::serialize::ToBuffer;
use aztec_js::wallet::{PrivateEventFilter, ProfileMode};
use aztec_key_store::AccountPrivacyKeys;
use aztec_pxe::PackedPrivateEvent;
use aztec_pxe::notes_filter::NotesFilter;
use aztec_pxe::pxe::{
    ExecuteUtilityOpts, ProfileTxOpts, ProveTxOpts, Pxe, PxeError, RegisteredTaggingSecretSource,
    SimulateTxOpts, TaggingSecretSource, TaggingSecretSourceKind,
};
use aztec_stdlib::abi::{
    ContractArtifact, EventSelector, FunctionCall, contract_artifact_from_buffer,
    contract_artifact_to_buffer,
};
use aztec_stdlib::auth_witness::AuthWitness;
use aztec_stdlib::aztec_address::AztecAddress;
use aztec_stdlib::contract::ContractInstancePreimage;
use aztec_stdlib::note::NoteStatus;
use aztec_stdlib::tx::{SimulationOverrides, TxExecutionRequest};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

#[derive(Debug, thiserror::Error)]
pub enum CallError {
    #[error("the native PXE has no method {0}")]
    UnknownMethod(String),
    #[error("{method}: argument {index} is missing")]
    MissingArgument { method: String, index: usize },
    #[error("{method}: argument {index} is not valid: {reason}")]
    InvalidArgument {
        method: String,
        index: usize,
        reason: String,
    },
    #[error("the arguments are not a JSON array: {0}")]
    InvalidArguments(serde_json::Error),
    #[error("{0}")]
    Encode(String),
    #[error(transparent)]
    Pxe(#[from] PxeError),
}

/// Runs `method` on the PXE with `args`, a JSON array, and returns the result as JSON text.
pub async fn call(pxe: &Pxe, method: &str, args: &str) -> Result<String, CallError> {
    let args: Vec<Value> = serde_json::from_str(args).map_err(CallError::InvalidArguments)?;
    let a = Args { method, args };
    let result = match method {
        "sync" => {
            pxe.sync().await?;
            Value::Null
        }
        "stop" => {
            pxe.stop().await?;
            Value::Null
        }
        "getSyncedBlockHeader" => encode(pxe.get_synced_block_header().await?)?,
        "getContractInstance" => {
            let address: AztecAddress = a.get(0)?;
            encode(pxe.get_contract_instance(&address).await?)?
        }
        "getContractArtifact" => {
            let id: Fr = a.get(0)?;
            match pxe.get_contract_artifact(id).await? {
                Some(artifact) => Value::String(artifact_text(&artifact)?),
                None => Value::Null,
            }
        }
        "getContracts" => encode(pxe.get_contracts().await?)?,
        "getRegisteredAccounts" => encode(pxe.get_registered_accounts().await?)?,
        "registerAccount" => {
            let keys: AccountPrivacyKeysJson = a.get(0)?;
            let partial_address: Fr = a.get(1)?;
            encode(pxe.register_account(&keys.into(), partial_address).await?)?
        }
        "registerContractClass" => {
            let text: String = a.get(0)?;
            let artifact =
                contract_artifact_from_buffer(text.as_bytes()).map_err(|e| a.invalid(0, e))?;
            pxe.register_contract_class(&artifact).await?;
            Value::Null
        }
        "registerContract" => {
            let instance: ContractInstancePreimage = a.get(0)?;
            encode(pxe.register_contract(instance).await?)?
        }
        "registerTaggingSecretSource" => {
            let source: TaggingSecretSourceJson = a.get(0)?;
            pxe.register_tagging_secret_source(source.into()).await?;
            Value::Null
        }
        "getTaggingSecretSources" => {
            let filter: Option<KindFilterJson> = a.optional(0)?;
            let kind = filter
                .and_then(|f| f.kind)
                .map(TaggingSecretSourceKind::from);
            let sources = pxe.get_tagging_secret_sources(kind).await?;
            Value::Array(sources.iter().map(registered_source_json).collect())
        }
        "simulateTx" => {
            let request: TxExecutionRequest = a.get(0)?;
            let opts: SimulateTxOptsJson = a.get(1)?;
            encode(pxe.simulate_tx(request, opts.into()).await?)?
        }
        "proveTx" => {
            let request: TxExecutionRequest = a.get(0)?;
            let opts: ProveTxOptsJson = a.get(1)?;
            encode(pxe.prove_tx(request, opts.into()).await?)?
        }
        "profileTx" => {
            let request: TxExecutionRequest = a.get(0)?;
            let opts: ProfileTxOptsJson = a.get(1)?;
            encode(pxe.profile_tx(request, opts.into()).await?)?
        }
        "executeUtility" => {
            let call: FunctionCall = a.get(0)?;
            let opts: ExecuteUtilityOptsJson = a.get(1)?;
            encode(pxe.execute_utility(call, opts.into()).await?)?
        }
        "getPrivateEvents" => {
            let selector: EventSelector = a.get(0)?;
            let filter: PrivateEventFilter = a.get(1)?;
            let events = pxe.get_private_events(selector, filter).await?;
            Value::Array(events.iter().map(event_json).collect::<Result<_, _>>()?)
        }
        "getNotes" => {
            let filter: NotesFilterJson = a.get(0)?;
            let notes = pxe.get_notes(filter.into()).await?;
            Value::Array(
                notes
                    .iter()
                    .map(|note| Value::String(format!("0x{}", hex::encode(note.to_buffer()))))
                    .collect(),
            )
        }
        other => return Err(CallError::UnknownMethod(other.to_string())),
    };
    serde_json::to_string(&result).map_err(|e| CallError::Encode(e.to_string()))
}

struct Args<'a> {
    method: &'a str,
    args: Vec<Value>,
}

impl Args<'_> {
    fn get<T: DeserializeOwned>(&self, index: usize) -> Result<T, CallError> {
        match self.args.get(index) {
            None | Some(Value::Null) => Err(CallError::MissingArgument {
                method: self.method.to_string(),
                index,
            }),
            Some(value) => T::deserialize(value).map_err(|e| self.invalid(index, e)),
        }
    }

    fn optional<T: DeserializeOwned>(&self, index: usize) -> Result<Option<T>, CallError> {
        match self.args.get(index) {
            None | Some(Value::Null) => Ok(None),
            Some(value) => T::deserialize(value)
                .map(Some)
                .map_err(|e| self.invalid(index, e)),
        }
    }

    fn invalid(&self, index: usize, reason: impl ToString) -> CallError {
        CallError::InvalidArgument {
            method: self.method.to_string(),
            index,
            reason: reason.to_string(),
        }
    }
}

fn encode(value: impl serde::Serialize) -> Result<Value, CallError> {
    serde_json::to_value(value).map_err(|e| CallError::Encode(e.to_string()))
}

fn artifact_text(artifact: &ContractArtifact) -> Result<String, CallError> {
    let bytes =
        contract_artifact_to_buffer(artifact).map_err(|e| CallError::Encode(e.to_string()))?;
    String::from_utf8(bytes).map_err(|e| CallError::Encode(e.to_string()))
}

fn event_json(event: &PackedPrivateEvent) -> Result<Value, CallError> {
    Ok(json!({
        "packedEvent": encode(&event.packed_event)?,
        "eventSelector": encode(event.event_selector)?,
        "l2BlockNumber": encode(event.l2_block_number)?,
        "l2BlockHash": encode(event.l2_block_hash)?,
        "txHash": encode(event.tx_hash)?,
    }))
}

fn registered_source_json(source: &RegisteredTaggingSecretSource) -> Value {
    match source {
        RegisteredTaggingSecretSource::AddressDerived { sender } => {
            json!({ "kind": "address-derived", "sender": sender.to_string() })
        }
        RegisteredTaggingSecretSource::ArbitrarySecret { recipient, secret } => json!({
            "kind": "arbitrary-secret",
            "recipient": recipient.to_string(),
            "secret": secret.to_string(),
        }),
        RegisteredTaggingSecretSource::Handshake { recipient, secret } => json!({
            "kind": "handshake",
            "recipient": recipient.to_string(),
            "secret": secret.to_string(),
        }),
    }
}

/// TS `AccountPrivacyKeys`, as `jsonStringify` writes it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccountPrivacyKeysJson {
    master_nullifier_hiding_secret_key: Fq,
    master_incoming_viewing_secret_key: Fq,
    master_outgoing_viewing_secret_key: Fq,
    master_tagging_secret_key: Fq,
    master_message_signing_public_key: Point,
    master_fallback_public_key: Point,
}

impl From<AccountPrivacyKeysJson> for AccountPrivacyKeys {
    fn from(keys: AccountPrivacyKeysJson) -> Self {
        Self {
            master_nullifier_hiding_secret_key: keys.master_nullifier_hiding_secret_key,
            master_incoming_viewing_secret_key: keys.master_incoming_viewing_secret_key,
            master_outgoing_viewing_secret_key: keys.master_outgoing_viewing_secret_key,
            master_tagging_secret_key: keys.master_tagging_secret_key,
            master_message_signing_public_key: keys.master_message_signing_public_key,
            master_fallback_public_key: keys.master_fallback_public_key,
        }
    }
}

/// TS `TaggingSecretSource`.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
enum TaggingSecretSourceJson {
    AddressDerived {
        sender: AztecAddress,
    },
    ArbitrarySecret {
        recipient: AztecAddress,
        secret: Point,
    },
    Handshake {
        recipient: AztecAddress,
        #[serde(rename = "ephPk")]
        eph_pk: Fr,
    },
}

impl From<TaggingSecretSourceJson> for TaggingSecretSource {
    fn from(source: TaggingSecretSourceJson) -> Self {
        match source {
            TaggingSecretSourceJson::AddressDerived { sender } => Self::AddressDerived { sender },
            TaggingSecretSourceJson::ArbitrarySecret { recipient, secret } => {
                Self::ArbitrarySecret { recipient, secret }
            }
            TaggingSecretSourceJson::Handshake { recipient, eph_pk } => {
                Self::Handshake { recipient, eph_pk }
            }
        }
    }
}

#[derive(Deserialize)]
struct KindFilterJson {
    kind: Option<KindJson>,
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum KindJson {
    AddressDerived,
    ArbitrarySecret,
    Handshake,
}

impl From<KindJson> for TaggingSecretSourceKind {
    fn from(kind: KindJson) -> Self {
        match kind {
            KindJson::AddressDerived => Self::AddressDerived,
            KindJson::ArbitrarySecret => Self::ArbitrarySecret,
            KindJson::Handshake => Self::Handshake,
        }
    }
}

/// TS `SimulateTxOpts`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SimulateTxOptsJson {
    simulate_public: bool,
    skip_tx_validation: Option<bool>,
    skip_fee_enforcement: Option<bool>,
    skip_kernels: Option<bool>,
    overrides: Option<SimulationOverrides>,
    scopes: Vec<AztecAddress>,
    sender_for_tags: Option<AztecAddress>,
}

impl From<SimulateTxOptsJson> for SimulateTxOpts {
    fn from(o: SimulateTxOptsJson) -> Self {
        Self {
            simulate_public: o.simulate_public,
            skip_tx_validation: o.skip_tx_validation,
            skip_fee_enforcement: o.skip_fee_enforcement,
            skip_kernels: o.skip_kernels,
            overrides: o.overrides,
            scopes: o.scopes,
            sender_for_tags: o.sender_for_tags,
        }
    }
}

/// TS `ProveTxOpts`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProveTxOptsJson {
    scopes: Vec<AztecAddress>,
    sender_for_tags: Option<AztecAddress>,
}

impl From<ProveTxOptsJson> for ProveTxOpts {
    fn from(o: ProveTxOptsJson) -> Self {
        Self {
            scopes: o.scopes,
            sender_for_tags: o.sender_for_tags,
        }
    }
}

/// TS `ProfileTxOpts`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProfileTxOptsJson {
    profile_mode: ProfileModeJson,
    skip_proof_generation: Option<bool>,
    scopes: Vec<AztecAddress>,
    sender_for_tags: Option<AztecAddress>,
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum ProfileModeJson {
    Full,
    ExecutionSteps,
    Gates,
}

impl From<ProfileTxOptsJson> for ProfileTxOpts {
    fn from(o: ProfileTxOptsJson) -> Self {
        Self {
            profile_mode: match o.profile_mode {
                ProfileModeJson::Full => ProfileMode::Full,
                ProfileModeJson::ExecutionSteps => ProfileMode::ExecutionSteps,
                ProfileModeJson::Gates => ProfileMode::Gates,
            },
            skip_proof_generation: o.skip_proof_generation,
            scopes: o.scopes,
            sender_for_tags: o.sender_for_tags,
        }
    }
}

/// TS `ExecuteUtilityOpts`.
#[derive(Deserialize)]
struct ExecuteUtilityOptsJson {
    authwits: Option<Vec<AuthWitness>>,
    scopes: Vec<AztecAddress>,
}

impl From<ExecuteUtilityOptsJson> for ExecuteUtilityOpts {
    fn from(o: ExecuteUtilityOptsJson) -> Self {
        Self {
            authwits: o.authwits,
            scopes: o.scopes,
        }
    }
}

/// TS `NotesFilter`. `status` is the `NoteStatus` enum's number.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NotesFilterJson {
    contract_address: AztecAddress,
    owner: Option<AztecAddress>,
    storage_slot: Option<Fr>,
    status: Option<u64>,
    siloed_nullifier: Option<Fr>,
    scopes: Vec<AztecAddress>,
}

impl From<NotesFilterJson> for NotesFilter {
    fn from(f: NotesFilterJson) -> Self {
        let mut filter = NotesFilter::new(f.contract_address, f.scopes);
        filter.owner = f.owner;
        filter.storage_slot = f.storage_slot;
        filter.status = f.status.and_then(|s| NoteStatus::try_from(s).ok());
        filter.siloed_nullifier = f.siloed_nullifier;
        filter
    }
}
