use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use rand::rngs::OsRng;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

use crate::domain::types::LicenseStatus;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LeaseHeader {
    pub alg: String, // "EdDSA"
    pub typ: String, // "RASAVA-LEASE"
    pub kid: String, // Key ID for zero-downtime key rotation
}

/// Tamper-proof offline license lease signed by the Cloud Ed25519 key.
/// Electron / Rust local-bridge verifies this completely offline.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LicenseLeaseClaims {
    pub iss: String, // "https://api.rasava.in"
    pub station_id: Uuid,
    pub station_code: String,
    pub pairing_generation: i32,
    pub tenant_id: Uuid,
    pub outlet_id: Uuid,
    pub status: LicenseStatus,
    pub plan_code: Option<String>,
    pub plan_name: Option<String>,
    pub valid_until_utc: i64,
    pub grace_until_utc: i64,
    pub license_version: i64,
    pub issued_at_utc: i64,
    /// When the client should ideally check in online again (still works offline past this).
    pub refresh_after_utc: i64,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum LeaseError {
    #[error("Key encoding error: {0}")]
    KeyError(String),
}

/// Generates a new Ed25519 signing keypair and returns `(private_b64, public_b64)`.
pub fn generate_ed25519_keypair_b64() -> (String, String) {
    let signing = SigningKey::generate(&mut OsRng);
    let verifying = signing.verifying_key();
    (
        URL_SAFE_NO_PAD.encode(signing.to_bytes()),
        URL_SAFE_NO_PAD.encode(verifying.to_bytes()),
    )
}

pub fn signing_key_from_b64(b64: &str) -> Result<SigningKey, LeaseError> {
    let raw = URL_SAFE_NO_PAD
        .decode(b64.trim())
        .map_err(|e| LeaseError::KeyError(e.to_string()))?;
    let bytes: [u8; 32] = raw
        .try_into()
        .map_err(|_| LeaseError::KeyError("Ed25519 private key must be 32 bytes".into()))?;
    Ok(SigningKey::from_bytes(&bytes))
}

pub fn verifying_key_from_b64(b64: &str) -> Result<VerifyingKey, LeaseError> {
    let raw = URL_SAFE_NO_PAD
        .decode(b64.trim())
        .map_err(|e| LeaseError::KeyError(e.to_string()))?;
    let bytes: [u8; 32] = raw
        .try_into()
        .map_err(|_| LeaseError::KeyError("Ed25519 public key must be 32 bytes".into()))?;
    VerifyingKey::from_bytes(&bytes).map_err(|e| LeaseError::KeyError(e.to_string()))
}

/// Signs a `LicenseLeaseClaims` into compact `base64url(header).base64url(payload).base64url(sig)`.
pub fn sign_license_lease(
    signing_key: &SigningKey,
    kid: &str,
    claims: &LicenseLeaseClaims,
) -> Result<String, LeaseError> {
    let header = LeaseHeader {
        alg: "EdDSA".to_string(),
        typ: "RASAVA-LEASE".to_string(),
        kid: kid.to_string(),
    };
    let h_bytes =
        serde_json::to_vec(&header).map_err(|e| LeaseError::KeyError(e.to_string()))?;
    let p_bytes =
        serde_json::to_vec(claims).map_err(|e| LeaseError::KeyError(e.to_string()))?;
    let h_b64 = URL_SAFE_NO_PAD.encode(h_bytes);
    let p_b64 = URL_SAFE_NO_PAD.encode(p_bytes);
    let signing_input = format!("{h_b64}.{p_b64}");
    let sig: Signature = signing_key.sign(signing_input.as_bytes());
    let s_b64 = URL_SAFE_NO_PAD.encode(sig.to_bytes());
    Ok(format!("{signing_input}.{s_b64}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::types::new_id;
    use ed25519_dalek::Verifier;
    use std::collections::HashMap;

    #[derive(Debug, Error, PartialEq, Eq)]
    enum VerifyError {
        #[error("Malformed")]
        Malformed,
        #[error("UnsupportedAlg")]
        UnsupportedAlg,
        #[error("UnknownKid")]
        UnknownKid,
        #[error("InvalidSignature")]
        InvalidSignature,
    }

    fn verify_license_lease(
        token: &str,
        trusted_keys: &HashMap<String, VerifyingKey>,
    ) -> Result<(LeaseHeader, LicenseLeaseClaims), VerifyError> {
        let mut parts = token.split('.');
        let (Some(h_b64), Some(p_b64), Some(s_b64), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(VerifyError::Malformed);
        };
        let h_bytes = URL_SAFE_NO_PAD.decode(h_b64).map_err(|_| VerifyError::Malformed)?;
        let header: LeaseHeader = serde_json::from_slice(&h_bytes).map_err(|_| VerifyError::Malformed)?;
        if header.alg != "EdDSA" || header.typ != "RASAVA-LEASE" {
            return Err(VerifyError::UnsupportedAlg);
        }
        let key = trusted_keys.get(&header.kid).ok_or(VerifyError::UnknownKid)?;
        let sig_bytes = URL_SAFE_NO_PAD.decode(s_b64).map_err(|_| VerifyError::Malformed)?;
        let sig_arr: [u8; 64] = sig_bytes.try_into().map_err(|_| VerifyError::InvalidSignature)?;
        let sig = Signature::from_bytes(&sig_arr);
        let signing_input = format!("{h_b64}.{p_b64}");
        key.verify(signing_input.as_bytes(), &sig).map_err(|_| VerifyError::InvalidSignature)?;
        let p_bytes = URL_SAFE_NO_PAD.decode(p_b64).map_err(|_| VerifyError::Malformed)?;
        let claims: LicenseLeaseClaims = serde_json::from_slice(&p_bytes).map_err(|_| VerifyError::Malformed)?;
        Ok((header, claims))
    }

    #[test]
    fn signs_verifies_and_rejects_tampering() {
        let (priv_b64, pub_b64) = generate_ed25519_keypair_b64();
        let sk = signing_key_from_b64(&priv_b64).unwrap();
        let vk = verifying_key_from_b64(&pub_b64).unwrap();

        let claims = LicenseLeaseClaims {
            iss: "https://api.rasava.in".into(),
            station_id: new_id(),
            station_code: "MS-OUT001".into(),
            pairing_generation: 1,
            tenant_id: new_id(),
            outlet_id: new_id(),
            status: LicenseStatus::Active,
            plan_code: Some("YEARLY".into()),
            plan_name: Some("Yearly Plan (1 Month Free)".into()),
            valid_until_utc: 2_000_000_000,
            grace_until_utc: 2_000_604_800,
            license_version: 2,
            issued_at_utc: 1_800_000_000,
            refresh_after_utc: 1_800_021_600,
        };

        let token = sign_license_lease(&sk, "k1", &claims).unwrap();
        let mut keys = HashMap::new();
        keys.insert("k1".to_string(), vk);

        let (hdr, verified) = verify_license_lease(&token, &keys).unwrap();
        assert_eq!(hdr.kid, "k1");
        assert_eq!(verified.outlet_id, claims.outlet_id);
        assert_eq!(verified.valid_until_utc, claims.valid_until_utc);

        // Tamper payload (change valid_until_utc) -> signature MUST fail
        let mut parts: Vec<&str> = token.split('.').collect();
        let mut tampered = claims.clone();
        tampered.valid_until_utc += 86_400 * 365;
        let bad_payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&tampered).unwrap());
        parts[1] = &bad_payload;
        let bad_token = parts.join(".");
        assert_eq!(
            verify_license_lease(&bad_token, &keys),
            Err(VerifyError::InvalidSignature)
        );
    }

    #[test]
    fn supports_key_rotation_with_multiple_trusted_keys() {
        let (priv1, pub1) = generate_ed25519_keypair_b64();
        let (_priv2, pub2) = generate_ed25519_keypair_b64();
        let sk1 = signing_key_from_b64(&priv1).unwrap();

        let claims = LicenseLeaseClaims {
            iss: "https://api.rasava.in".into(),
            station_id: new_id(),
            station_code: "MS-OUT001".into(),
            pairing_generation: 1,
            tenant_id: new_id(),
            outlet_id: new_id(),
            status: LicenseStatus::Active,
            plan_code: Some("MONTHLY".into()),
            plan_name: Some("Monthly Plan".into()),
            valid_until_utc: 2_000_000_000,
            grace_until_utc: 2_000_604_800,
            license_version: 1,
            issued_at_utc: 1_800_000_000,
            refresh_after_utc: 1_800_021_600,
        };

        let old_token = sign_license_lease(&sk1, "k1", &claims).unwrap();
        let mut rotated_keyset = HashMap::new();
        rotated_keyset.insert("k1".into(), verifying_key_from_b64(&pub1).unwrap());
        rotated_keyset.insert("k2".into(), verifying_key_from_b64(&pub2).unwrap());

        assert!(verify_license_lease(&old_token, &rotated_keyset).is_ok());
    }
}
