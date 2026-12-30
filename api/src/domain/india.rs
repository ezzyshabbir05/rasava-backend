use chrono::{DateTime, Datelike, Utc};
use chrono_tz::Asia::Kolkata;
use thiserror::Error;

/// Official Indian GST State / UT Codes (GSTN).
pub fn state_name_from_code(code: &str) -> Option<&'static str> {
    match code {
        "01" => Some("Jammu & Kashmir"),
        "02" => Some("Himachal Pradesh"),
        "03" => Some("Punjab"),
        "04" => Some("Chandigarh"),
        "05" => Some("Uttarakhand"),
        "06" => Some("Haryana"),
        "07" => Some("Delhi"),
        "08" => Some("Rajasthan"),
        "09" => Some("Uttar Pradesh"),
        "10" => Some("Bihar"),
        "11" => Some("Sikkim"),
        "12" => Some("Arunachal Pradesh"),
        "13" => Some("Nagaland"),
        "14" => Some("Manipur"),
        "15" => Some("Mizoram"),
        "16" => Some("Tripura"),
        "17" => Some("Meghalaya"),
        "18" => Some("Assam"),
        "19" => Some("West Bengal"),
        "20" => Some("Jharkhand"),
        "21" => Some("Odisha"),
        "22" => Some("Chhattisgarh"),
        "23" => Some("Madhya Pradesh"),
        "24" => Some("Gujarat"),
        "26" => Some("Dadra & Nagar Haveli and Daman & Diu"),
        "27" => Some("Maharashtra"),
        "28" => Some("Andhra Pradesh (Old)"),
        "29" => Some("Karnataka"),
        "30" => Some("Goa"),
        "31" => Some("Lakshadweep"),
        "32" => Some("Kerala"),
        "33" => Some("Tamil Nadu"),
        "34" => Some("Puducherry"),
        "35" => Some("Andaman & Nicobar Islands"),
        "36" => Some("Telangana"),
        "37" => Some("Andhra Pradesh"),
        "38" => Some("Ladakh"),
        "97" => Some("Other Territory"),
        _ => None,
    }
}

/// Official Indian GST rate slabs for restaurant & packaged food/beverages (in basis points).
pub const VALID_GST_SLABS: &[i32] = &[0, 500, 1200, 1800, 2800];

/// Validates that a GST rate in basis points matches an official Indian GST slab.
pub fn validate_gst_rate_bps(bps: i32) -> Result<i32, IndiaValidationError> {
    if VALID_GST_SLABS.contains(&bps) {
        Ok(bps)
    } else {
        Err(IndiaValidationError::InvalidGstRate)
    }
}

/// Splits an integer GST tax amount (in paise) 50/50 into `(cgst_minor, sgst_minor)`.
/// Any odd remainder paisa is assigned to SGST so `cgst + sgst == tax_minor` exactly.
pub fn gst_cgst_sgst_split(tax_minor: i64) -> (i64, i64) {
    let cgst = tax_minor / 2;
    let sgst = tax_minor - cgst;
    (cgst, sgst)
}

#[derive(Debug, Error, PartialEq, Eq)]
#[allow(clippy::enum_variant_names)]
pub enum IndiaValidationError {
    #[error("Invalid GSTIN format or checksum")]
    InvalidGstin,
    #[error("Invalid GST slab (allowed: 0%, 5%, 12%, 18%, 28%)")]
    InvalidGstRate,
    #[error("Invalid PAN format")]
    InvalidPan,
    #[error("Invalid FSSAI license number (must be 14 digits)")]
    InvalidFssai,
    #[error("Invalid Indian pincode (must be 6 digits and cannot start with 0)")]
    InvalidPincode,
    #[error("Invalid phone number (expected 10-digit Indian mobile or E.164 format)")]
    InvalidPhone,
}

const GSTIN_CHARS: &[u8; 36] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

fn gstin_char_val(b: u8) -> Option<u32> {
    GSTIN_CHARS.iter().position(|&c| c == b).map(|p| p as u32)
}

/// Validates a 15-character Indian GSTIN including official mod-36 checksum & state code.
/// Returns normalized uppercase GSTIN + derived 2-digit GST state code.
pub fn validate_gstin(raw: &str) -> Result<(String, String), IndiaValidationError> {
    let s = raw.trim().to_ascii_uppercase();
    let bytes = s.as_bytes();
    if bytes.len() != 15 {
        return Err(IndiaValidationError::InvalidGstin);
    }

    let state_code = &s[0..2];
    if state_name_from_code(state_code).is_none() {
        return Err(IndiaValidationError::InvalidGstin);
    }

    // Characters 2..12 must be a valid PAN
    if validate_pan(&s[2..12]).is_err() {
        return Err(IndiaValidationError::InvalidGstin);
    }

    // Char 12: entity code (1-9 or A-Z, never '0')
    if !bytes[12].is_ascii_alphanumeric() || bytes[12] == b'0' {
        return Err(IndiaValidationError::InvalidGstin);
    }

    // Char 13: default 'Z'
    if bytes[13] != b'Z' {
        return Err(IndiaValidationError::InvalidGstin);
    }

    // Mod-36 checksum on first 14 characters
    let mut sum: u32 = 0;
    for (idx, &b) in bytes[0..14].iter().enumerate() {
        let code_point = gstin_char_val(b).ok_or(IndiaValidationError::InvalidGstin)?;
        let factor = if idx % 2 == 0 { 1 } else { 2 };
        let product = code_point * factor;
        sum += (product / 36) + (product % 36);
    }
    let check_val = (36 - (sum % 36)) % 36;
    let expected_check = GSTIN_CHARS[check_val as usize];
    if bytes[14] != expected_check {
        return Err(IndiaValidationError::InvalidGstin);
    }

    Ok((s.clone(), state_code.to_string()))
}

/// Validates a 10-character Indian PAN (AAAAA9999A).
pub fn validate_pan(raw: &str) -> Result<String, IndiaValidationError> {
    let s = raw.trim().to_ascii_uppercase();
    let b = s.as_bytes();
    if b.len() != 10 {
        return Err(IndiaValidationError::InvalidPan);
    }
    let letters_ok = b[0..5].iter().all(|c| c.is_ascii_uppercase()) && b[9].is_ascii_uppercase();
    let digits_ok = b[5..9].iter().all(|c| c.is_ascii_digit());
    if !letters_ok || !digits_ok {
        return Err(IndiaValidationError::InvalidPan);
    }
    Ok(s)
}

/// Validates a 14-digit Indian FSSAI license / registration number.
pub fn validate_fssai(raw: &str) -> Result<String, IndiaValidationError> {
    let s = raw.trim();
    if s.len() != 14 || !s.bytes().all(|c| c.is_ascii_digit()) {
        return Err(IndiaValidationError::InvalidFssai);
    }
    Ok(s.to_string())
}

/// Validates a 6-digit Indian pincode.
pub fn validate_pincode(raw: &str) -> Result<String, IndiaValidationError> {
    let s = raw.trim();
    if s.len() != 6 || s.starts_with('0') || !s.bytes().all(|c| c.is_ascii_digit()) {
        return Err(IndiaValidationError::InvalidPincode);
    }
    Ok(s.to_string())
}

/// Normalizes an Indian mobile number or E.164 phone number to E.164 format.
pub fn normalize_phone(raw: &str) -> Result<String, IndiaValidationError> {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_digit() || *c == '+')
        .collect();
    if cleaned.len() == 10 && cleaned.bytes().all(|c| c.is_ascii_digit()) {
        let first = cleaned.as_bytes()[0];
        if (b'6'..=b'9').contains(&first) {
            return Ok(format!("+91{cleaned}"));
        }
        return Err(IndiaValidationError::InvalidPhone);
    }
    if cleaned.starts_with('+')
        && cleaned.len() >= 11
        && cleaned.len() <= 16
        && cleaned[1..].bytes().all(|c| c.is_ascii_digit())
    {
        return Ok(cleaned);
    }
    if cleaned.len() == 12
        && cleaned.starts_with("91")
        && cleaned.bytes().all(|c| c.is_ascii_digit())
    {
        return Ok(format!("+{cleaned}"));
    }
    Err(IndiaValidationError::InvalidPhone)
}

/// Computes the India Financial Year code (Apr–Mar) in IST, e.g. `FY2627`.
pub fn india_fy_code(at_utc: DateTime<Utc>) -> String {
    let ist = at_utc.with_timezone(&Kolkata);
    let year = ist.year();
    let month = ist.month();
    let start_year = if month >= 4 { year } else { year - 1 };
    let end_year = start_year + 1;
    format!("FY{:02}{:02}", start_year % 100, end_year % 100)
}

/// Short FY digits for receipt numbers, e.g. `2627`.
pub fn india_fy_short(at_utc: DateTime<Utc>) -> String {
    let ist = at_utc.with_timezone(&Kolkata);
    let year = ist.year();
    let month = ist.month();
    let start_year = if month >= 4 { year } else { year - 1 };
    let end_year = start_year + 1;
    format!("{:02}{:02}", start_year % 100, end_year % 100)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn validates_real_gstin_checksum() {
        // Compute a valid Karnataka GSTIN for unit testing
        let base = "29ABCDE1234F1Z";
        let mut sum: u32 = 0;
        for (idx, &b) in base.as_bytes().iter().enumerate() {
            let v = gstin_char_val(b).unwrap();
            let f = if idx % 2 == 0 { 1 } else { 2 };
            let p = v * f;
            sum += (p / 36) + (p % 36);
        }
        let check = GSTIN_CHARS[((36 - (sum % 36)) % 36) as usize] as char;
        let full = format!("{base}{check}");
        let (norm, state) = validate_gstin(&full.to_lowercase()).unwrap();
        assert_eq!(norm, full);
        assert_eq!(state, "29");
        assert_eq!(state_name_from_code(&state), Some("Karnataka"));

        // Flip last char -> must fail checksum
        let bad_last = if check == '0' { '1' } else { '0' };
        let bad = format!("{base}{bad_last}");
        assert_eq!(validate_gstin(&bad), Err(IndiaValidationError::InvalidGstin));
    }

    #[test]
    fn validates_pan_fssai_pincode_phone() {
        assert_eq!(validate_pan("abcde1234f").unwrap(), "ABCDE1234F");
        assert!(validate_pan("12345ABCDE").is_err());

        assert_eq!(validate_fssai("11223344556677").unwrap(), "11223344556677");
        assert!(validate_fssai("112233").is_err());

        assert_eq!(validate_pincode("560038").unwrap(), "560038");
        assert!(validate_pincode("060038").is_err());

        assert_eq!(normalize_phone("9876543210").unwrap(), "+919876543210");
        assert_eq!(normalize_phone("91 98765-43210").unwrap(), "+919876543210");
        assert_eq!(normalize_phone("+919876543210").unwrap(), "+919876543210");
        assert!(normalize_phone("12345").is_err());
    }

    #[test]
    fn computes_india_financial_year_in_ist() {
        // 2026-03-31 19:00 UTC == 2026-04-01 00:30 IST -> FY2627!
        let boundary = Utc.with_ymd_and_hms(2026, 3, 31, 19, 0, 0).unwrap();
        assert_eq!(india_fy_code(boundary), "FY2627");
        assert_eq!(india_fy_short(boundary), "2627");

        // 2026-03-31 18:00 UTC == 2026-03-31 23:30 IST -> FY2526!
        let before = Utc.with_ymd_and_hms(2026, 3, 31, 18, 0, 0).unwrap();
        assert_eq!(india_fy_code(before), "FY2526");
    }

    #[test]
    fn validates_gst_slabs_and_splits_cgst_sgst() {
        for &slab in VALID_GST_SLABS {
            assert_eq!(validate_gst_rate_bps(slab), Ok(slab));
        }
        assert_eq!(validate_gst_rate_bps(750), Err(IndiaValidationError::InvalidGstRate));
        assert_eq!(gst_cgst_sgst_split(100), (50, 50));
        assert_eq!(gst_cgst_sgst_split(101), (50, 51));
        assert_eq!(gst_cgst_sgst_split(0), (0, 0));
    }
}
