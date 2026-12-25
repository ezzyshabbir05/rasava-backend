use chrono::{DateTime, Datelike, Duration, Months, TimeZone, Utc};
use chrono_tz::Asia::Kolkata;

use crate::domain::types::LicenseStatus;

/// Exact Phase 1 flat plan pricing constants (minor units = paise, GST = 0).
pub const MONTHLY_PRICE_PAISE: i64 = 74_900; // ₹749
pub const QUARTERLY_PRICE_PAISE: i64 = 209_900; // ₹2,099
pub const YEARLY_PRICE_PAISE: i64 = 829_900; // ₹8,299 (12 + 1 free = 13 months)

pub const DEFAULT_GRACE_DAYS: i64 = 7;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LicenseWindow {
    pub starts_at: DateTime<Utc>,
    pub valid_until: DateTime<Utc>,
    pub grace_until: DateTime<Utc>,
    pub total_months: u32,
}

/// Adds calendar months in IST (`Asia/Kolkata`), clamping day-of-month properly
/// (e.g., Jan 31 + 1 month = Feb 28 / Feb 29), then converts back to UTC.
pub fn add_months_ist(base_utc: DateTime<Utc>, months: u32) -> DateTime<Utc> {
    let ist = base_utc.with_timezone(&Kolkata);
    let naive_ist = ist.naive_local();
    let shifted = naive_ist
        .checked_add_months(Months::new(months))
        .expect("calendar month addition overflow");
    // Resolve cleanly in IST (Asia/Kolkata has no DST).
    Kolkata
        .from_local_datetime(&shifted)
        .single()
        .expect("Asia/Kolkata has no DST ambiguity")
        .with_timezone(&Utc)
}

/// Computes activation or early-renewal license window.
/// - If `current_valid_until` is in the future relative to `now_utc`, stacks seamlessly from it.
/// - Otherwise starts fresh from `now_utc`.
pub fn compute_license_window(
    now_utc: DateTime<Utc>,
    current_valid_until: Option<DateTime<Utc>>,
    current_status: Option<LicenseStatus>,
    paid_months: u32,
    bonus_months: u32,
    grace_days: i64,
) -> LicenseWindow {
    let total_months = paid_months + bonus_months;
    let can_stack = matches!(
        current_status,
        Some(LicenseStatus::Active) | Some(LicenseStatus::GracePeriod)
    );
    let starts_at = match (can_stack, current_valid_until) {
        (true, Some(existing)) if existing > now_utc => existing,
        _ => now_utc,
    };
    let valid_until = add_months_ist(starts_at, total_months);
    let grace_until = valid_until + Duration::days(grace_days.max(0));

    LicenseWindow {
        starts_at,
        valid_until,
        grace_until,
        total_months,
    }
}

/// Computes flat payable amounts in paise.
/// Because Rasava is currently not GST-registered (`is_tax_applicable = false`, `gst_rate_bps = 0`),
/// `gst_amount_minor` is 0 and `total_amount_minor == base_amount_minor`.
pub fn compute_plan_amount(
    price_minor: i64,
    is_tax_applicable: bool,
    gst_rate_bps: i32,
) -> (i64, i64, i64) {
    if !is_tax_applicable || gst_rate_bps <= 0 {
        return (price_minor, 0, price_minor);
    }
    // Ready if GST registration is enabled later (rounded half-up integer math).
    let gst_minor = ((price_minor as i128 * gst_rate_bps as i128) + 5_000) / 10_000;
    let gst = gst_minor as i64;
    (price_minor, gst, price_minor + gst)
}

/// Derives the real-time effective license status at `now_utc`.
pub fn derive_effective_status(
    stored_status: LicenseStatus,
    valid_until: Option<DateTime<Utc>>,
    grace_until: Option<DateTime<Utc>>,
    now_utc: DateTime<Utc>,
) -> LicenseStatus {
    match stored_status {
        LicenseStatus::PendingActivation | LicenseStatus::Suspended | LicenseStatus::Cancelled => {
            stored_status
        }
        LicenseStatus::Active | LicenseStatus::GracePeriod | LicenseStatus::Expired => {
            let (Some(valid), Some(grace)) = (valid_until, grace_until) else {
                return LicenseStatus::PendingActivation;
            };
            if now_utc <= valid {
                LicenseStatus::Active
            } else if now_utc <= grace {
                LicenseStatus::GracePeriod
            } else {
                LicenseStatus::Expired
            }
        }
    }
}

/// Computes remaining whole days (ceiling for UX countdowns; 0 if expired).
pub fn remaining_days(valid_until: Option<DateTime<Utc>>, now_utc: DateTime<Utc>) -> i64 {
    match valid_until {
        Some(v) if v > now_utc => {
            let secs = (v - now_utc).num_seconds();
            (secs + 86_399) / 86_400
        }
        _ => 0,
    }
}

/// Monthly recurring revenue contribution in paise for MRR analytics.
pub fn monthly_equivalent_paise(price_minor: i64, paid_months: i16, bonus_months: i16) -> i64 {
    let total = (paid_months + bonus_months).max(1) as i64;
    price_minor / total
}

/// Helper to format a receipt number e.g. `RCP-2627-000042`.
pub fn format_receipt_number(fy_short: &str, seq: i64) -> String {
    format!("RCP-{fy_short}-{seq:06}")
}

/// Returns IST date string `YYYY-MM-DD`.
pub fn format_ist_date(at_utc: DateTime<Utc>) -> String {
    let ist = at_utc.with_timezone(&Kolkata);
    format!("{:04}-{:02}-{:02}", ist.year(), ist.month(), ist.day())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn yearly_plan_grants_13_months() {
        let now = Utc.with_ymd_and_hms(2026, 12, 25, 10, 0, 0).unwrap();
        let w = compute_license_window(now, None, None, 12, 1, 7);
        assert_eq!(w.total_months, 13);
        // 2026-12-25 + 13 months == 2028-01-25
        assert_eq!(format_ist_date(w.valid_until), "2028-01-25");
        assert_eq!(format_ist_date(w.grace_until), "2028-02-01");
    }

    #[test]
    fn early_renewal_stacks_on_existing_expiry() {
        let now = Utc.with_ymd_and_hms(2026, 12, 25, 10, 0, 0).unwrap();
        let existing = Utc.with_ymd_and_hms(2027, 1, 10, 10, 0, 0).unwrap();
        let w = compute_license_window(
            now,
            Some(existing),
            Some(LicenseStatus::Active),
            12,
            1,
            7,
        );
        assert_eq!(w.starts_at, existing);
        assert_eq!(format_ist_date(w.valid_until), "2028-02-10");
    }

    #[test]
    fn expired_or_suspended_renewal_starts_from_now() {
        let now = Utc.with_ymd_and_hms(2026, 12, 25, 10, 0, 0).unwrap();
        let old = Utc.with_ymd_and_hms(2026, 11, 1, 10, 0, 0).unwrap();
        let w = compute_license_window(now, Some(old), Some(LicenseStatus::Expired), 3, 0, 7);
        assert_eq!(w.starts_at, now);
        assert_eq!(format_ist_date(w.valid_until), "2027-03-25");
    }

    #[test]
    fn month_end_clamping_works_for_leap_and_non_leap_years() {
        let jan31_2027 = Utc.with_ymd_and_hms(2027, 1, 31, 6, 0, 0).unwrap();
        assert_eq!(format_ist_date(add_months_ist(jan31_2027, 1)), "2027-02-28");

        let jan31_2028 = Utc.with_ymd_and_hms(2028, 1, 31, 6, 0, 0).unwrap();
        assert_eq!(format_ist_date(add_months_ist(jan31_2028, 1)), "2028-02-29");
    }

    #[test]
    fn zero_gst_for_unregistered_supplier() {
        assert_eq!(
            compute_plan_amount(MONTHLY_PRICE_PAISE, false, 0),
            (74_900, 0, 74_900)
        );
        assert_eq!(
            compute_plan_amount(QUARTERLY_PRICE_PAISE, false, 0),
            (209_900, 0, 209_900)
        );
        assert_eq!(
            compute_plan_amount(YEARLY_PRICE_PAISE, false, 0),
            (829_900, 0, 829_900)
        );
    }

    #[test]
    fn derives_grace_and_expired_states() {
        let valid = Utc.with_ymd_and_hms(2027, 1, 10, 0, 0, 0).unwrap();
        let grace = valid + Duration::days(7);

        assert_eq!(
            derive_effective_status(
                LicenseStatus::Active,
                Some(valid),
                Some(grace),
                valid - Duration::seconds(1)
            ),
            LicenseStatus::Active
        );
        assert_eq!(
            derive_effective_status(
                LicenseStatus::Active,
                Some(valid),
                Some(grace),
                valid + Duration::days(2)
            ),
            LicenseStatus::GracePeriod
        );
        assert_eq!(
            derive_effective_status(
                LicenseStatus::Active,
                Some(valid),
                Some(grace),
                grace + Duration::seconds(1)
            ),
            LicenseStatus::Expired
        );
        assert_eq!(
            derive_effective_status(
                LicenseStatus::Suspended,
                Some(valid),
                Some(grace),
                valid - Duration::days(5)
            ),
            LicenseStatus::Suspended
        );
    }
}
