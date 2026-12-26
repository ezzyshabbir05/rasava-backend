use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::rngs::OsRng;
use rand::RngCore;
use sha2::{Digest, Sha256};

/// Unambiguous Base32-like alphabet (no 0/O/1/I confusion when read over phone or across a counter).
const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/// Generates a 6-character cryptographically secure RFC 8628 user code formatted as `XXX-XXX`
/// (~1.07 billion combinations, 10-minute TTL, protected by sliding-window rate limits).
pub fn generate_user_code() -> String {
    let mut bytes = [0u8; 6];
    OsRng.fill_bytes(&mut bytes);
    let chars: Vec<char> = bytes
        .iter()
        .map(|b| ALPHABET[(b & 0x1f) as usize] as char)
        .collect();
    format!(
        "{}{}{}-{}{}{}",
        chars[0], chars[1], chars[2], chars[3], chars[4], chars[5]
    )
}

/// Generates a 256-bit cryptographically secure poll secret held only by the initiating Master PC.
pub fn generate_poll_secret() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    format!("rps_{}", URL_SAFE_NO_PAD.encode(bytes))
}

/// Normalizes a user-typed code (removes spaces/hyphens, uppercases).
pub fn normalize_user_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

/// Validates that a raw user-typed code normalizes to exactly 6 characters
/// from the unambiguous Base32 alphabet.
pub fn is_valid_user_code_format(raw: &str) -> bool {
    let norm = normalize_user_code(raw);
    norm.len() == 6 && norm.bytes().all(|b| ALPHABET.contains(&b))
}

/// Returns up to the first 3 normalized characters for safe audit/rate-limit logging.
pub fn code_prefix(raw: &str) -> String {
    normalize_user_code(raw).chars().take(3).collect()
}

/// Computes SHA-256 hex digest of the normalized user code (only hash is stored in DB).
pub fn hash_user_code(raw: &str) -> String {
    let normalized = normalize_user_code(raw);
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    hex::encode(hasher.finalize())
}

/// Computes SHA-256 hex digest of the poll secret.
pub fn hash_poll_secret(raw: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw.trim().as_bytes());
    hex::encode(hasher.finalize())
}

/// Produces a safe display mask (e.g. `K7M-***`) for audit logs & tables.
pub fn mask_user_code(raw: &str) -> String {
    let norm = normalize_user_code(raw);
    if norm.len() < 3 {
        return "***".to_string();
    }
    format!("{}-***", &norm[0..3])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_and_hashes_user_code_deterministically() {
        let code = generate_user_code();
        assert_eq!(code.len(), 7);
        assert_eq!(code.as_bytes()[3], b'-');
        assert!(is_valid_user_code_format(&code));
        assert!(is_valid_user_code_format(&code.to_lowercase().replace('-', " ")));

        assert_eq!(
            hash_user_code(&code),
            hash_user_code(&code.to_lowercase().replace('-', " "))
        );
        assert!(mask_user_code(&code).ends_with("-***"));

        let s1 = generate_poll_secret();
        let s2 = generate_poll_secret();
        assert!(s1.starts_with("rps_"));
        assert_ne!(s1, s2);
        assert_eq!(hash_poll_secret(&s1).len(), 64);
    }

    #[test]
    fn rejects_invalid_format_and_ambiguous_chars() {
        assert!(!is_valid_user_code_format(""));
        assert!(!is_valid_user_code_format("ABC-DE"));
        assert!(!is_valid_user_code_format("ABC-DEFG"));
        assert!(!is_valid_user_code_format("0BC-DEF"));
        assert!(!is_valid_user_code_format("OBC-DEF"));
        assert!(!is_valid_user_code_format("1BC-DEF"));
        assert!(!is_valid_user_code_format("IBC-DEF"));
        assert_eq!(code_prefix("ab-cdef"), "ABC");
    }
}
