use chrono::{DateTime, Utc};
use serde::Serialize;
use crate::domain::lease::{sign_license_lease, LicenseLeaseClaims};
use crate::domain::pricing::{derive_effective_status, remaining_days};
use crate::domain::LicenseStatus;
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::config::AppConfig;
use crate::error::{AppError, AppResult};

pub fn parse_license_status(s: &str) -> LicenseStatus {
    match s {
        "ACTIVE" => LicenseStatus::Active,
        "GRACE_PERIOD" => LicenseStatus::GracePeriod,
        "EXPIRED" => LicenseStatus::Expired,
        "SUSPENDED" => LicenseStatus::Suspended,
        "CANCELLED" => LicenseStatus::Cancelled,
        _ => LicenseStatus::PendingActivation,
    }
}

#[derive(Debug, Clone, FromRow)]
pub struct LicenseJoinRow {
    pub outlet_license_id: Uuid,
    pub status_text: String,
    pub plan_id: Option<Uuid>,
    pub plan_code: Option<String>,
    pub plan_name: Option<String>,
    pub price_minor: Option<i64>,
    pub paid_months: Option<i16>,
    pub bonus_months: Option<i16>,
    pub starts_at: Option<DateTime<Utc>>,
    pub valid_until: Option<DateTime<Utc>>,
    pub grace_until: Option<DateTime<Utc>>,
    pub license_version: i64,
    pub suspended_reason: Option<String>,
    pub admin_notes: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LicenseSummary {
    pub id: Uuid,
    pub status: LicenseStatus,
    pub stored_status: LicenseStatus,
    pub allows_pos_access: bool,
    pub plan_id: Option<Uuid>,
    pub plan_code: Option<String>,
    pub plan_name: Option<String>,
    pub price_minor: Option<i64>,
    pub paid_months: Option<i16>,
    pub bonus_months: Option<i16>,
    pub starts_at: Option<DateTime<Utc>>,
    pub valid_until: Option<DateTime<Utc>>,
    pub grace_until: Option<DateTime<Utc>>,
    pub days_remaining: i64,
    pub license_version: i64,
    pub suspended_reason: Option<String>,
    pub admin_notes: Option<String>,
}

impl LicenseJoinRow {
    pub fn into_summary(self, now_utc: DateTime<Utc>) -> LicenseSummary {
        let stored = parse_license_status(&self.status_text);
        let effective = derive_effective_status(stored, self.valid_until, self.grace_until, now_utc);
        let days_remaining = remaining_days(self.valid_until, now_utc);
        LicenseSummary {
            id: self.outlet_license_id,
            status: effective,
            stored_status: stored,
            allows_pos_access: effective.allows_pos_access(),
            plan_id: self.plan_id,
            plan_code: self.plan_code,
            plan_name: self.plan_name,
            price_minor: self.price_minor,
            paid_months: self.paid_months,
            bonus_months: self.bonus_months,
            starts_at: self.starts_at,
            valid_until: self.valid_until,
            grace_until: self.grace_until,
            days_remaining,
            license_version: self.license_version,
            suspended_reason: self.suspended_reason,
            admin_notes: self.admin_notes,
        }
    }
}

pub async fn fetch_outlet_license(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
) -> AppResult<LicenseJoinRow> {
    sqlx::query_as::<_, LicenseJoinRow>(
        r#"
        SELECT
          ol.id AS outlet_license_id,
          ol.status::text AS status_text,
          ol.plan_id,
          lp.code AS plan_code,
          lp.name AS plan_name,
          lp.price_minor,
          lp.paid_months,
          lp.bonus_months,
          ol.starts_at,
          ol.valid_until,
          ol.grace_until,
          ol.license_version,
          ol.suspended_reason,
          ol.admin_notes
        FROM outlet_licenses ol
        LEFT JOIN license_plans lp ON lp.id = ol.plan_id
        WHERE ol.outlet_id = $1
        "#,
    )
    .bind(outlet_id)
    .fetch_one(&mut **tx)
    .await
    .map_err(Into::into)
}

#[allow(clippy::too_many_arguments)]
pub fn issue_signed_lease(
    config: &AppConfig,
    station_id: Uuid,
    station_code: &str,
    pairing_generation: i32,
    tenant_id: Uuid,
    outlet_id: Uuid,
    summary: &LicenseSummary,
    now_utc: DateTime<Utc>,
) -> AppResult<String> {
    let claims = LicenseLeaseClaims {
        iss: config.public_api_url.clone(),
        station_id,
        station_code: station_code.to_string(),
        pairing_generation,
        tenant_id,
        outlet_id,
        status: summary.status,
        plan_code: summary.plan_code.clone(),
        plan_name: summary.plan_name.clone(),
        valid_until_utc: summary.valid_until.map(|d| d.timestamp()).unwrap_or(0),
        grace_until_utc: summary.grace_until.map(|d| d.timestamp()).unwrap_or(0),
        license_version: summary.license_version,
        issued_at_utc: now_utc.timestamp(),
        refresh_after_utc: now_utc.timestamp() + 6 * 3600,
    };
    sign_license_lease(&config.license_signing_key, &config.license_signing_kid, &claims)
        .map_err(|e| AppError::internal(format!("failed to sign license lease: {e}")))
}
