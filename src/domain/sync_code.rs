use rand::rngs::OsRng;
use rand::RngCore;
use sha2::{Digest, Sha256};

/// Unambiguous Base32-like alphabet (no 0/O/1/I confusion when read over phone).
const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/// Generates a 12-character cryptographically secure Sync Code formatted as `XXXX-XXXX-XXXX`.
pub fn generate_sync_code() -> String {
    let mut bytes = [0u8; 12];
    OsRng.fill_bytes(&mut bytes);
    let chars: Vec<char> = bytes
        .iter()
        .map(|b| ALPHABET[(b & 0x1f) as usize] as char)
        .collect();
    format!(
        "{}{}{}{}-{}{}{}{}-{}{}{}{}",
        chars[0],
        chars[1],
        chars[2],
        chars[3],
        chars[4],
        chars[5],
        chars[6],
        chars[7],
        chars[8],
        chars[9],
        chars[10],
        chars[11]
    )
}

/// Normalizes a user-typed Sync Code (removes spaces/hyphens, uppercases).
pub fn normalize_sync_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

/// Validates that a raw user-typed Sync Code normalizes to exactly 12 characters
/// from the unambiguous Base32 alphabet (catching typos like `0/O/1/I` before DB lookup).
pub fn is_valid_sync_code_format(raw: &str) -> bool {
    let norm = normalize_sync_code(raw);
    norm.len() == 12 && norm.bytes().all(|b| ALPHABET.contains(&b))
}

/// Returns up to the first 4 normalized characters for safe audit/rate-limit logging.
pub fn code_prefix(raw: &str) -> String {
    let norm = normalize_sync_code(raw);
    norm.chars().take(4).collect()
}

/// Computes SHA-256 hex digest of the normalized Sync Code (only the hash is stored in DB).
pub fn hash_sync_code(raw: &str) -> String {
    let normalized = normalize_sync_code(raw);
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    hex::encode(hasher.finalize())
}

/// Produces a safe display mask (e.g. `ABCD-****-9MPX`) for dashboards/audit logs.
pub fn mask_sync_code(formatted: &str) -> String {
    let norm = normalize_sync_code(formatted);
    if norm.len() < 8 {
        return "****".to_string();
    }
    format!("{}-****-{}", &norm[0..4], &norm[norm.len() - 4..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_and_hashes_deterministically() {
        let code = generate_sync_code();
        assert_eq!(code.len(), 14);
        assert_eq!(code.as_bytes()[4], b'-');
        assert_eq!(code.as_bytes()[9], b'-');
        assert!(is_valid_sync_code_format(&code));
        assert!(is_valid_sync_code_format(&code.to_lowercase().replace('-', " ")));

        let h1 = hash_sync_code(&code);
        let h2 = hash_sync_code(&code.to_lowercase().replace('-', " "));
        assert_eq!(h1, h2);

        let masked = mask_sync_code(&code);
        assert!(masked.contains("****"));
        assert_eq!(masked.len(), 14);
    }

    #[test]
    fn rejects_invalid_format_and_ambiguous_chars() {
        assert!(!is_valid_sync_code_format(""));
        assert!(!is_valid_sync_code_format("ABCD-EFGH"));
        assert!(!is_valid_sync_code_format("ABCD-EFGH-JKLM-NOPQ"));
        assert!(!is_valid_sync_code_format("0BCD-EFGH-JKLM")); // 0 disallowed
        assert!(!is_valid_sync_code_format("OBCD-EFGH-JKLM")); // O disallowed
        assert!(!is_valid_sync_code_format("1BCD-EFGH-JKLM")); // 1 disallowed
        assert!(!is_valid_sync_code_format("IBCD-EFGH-JKLM")); // I disallowed
        assert_eq!(code_prefix("ab-cd-ef"), "ABCD");
    }
}
