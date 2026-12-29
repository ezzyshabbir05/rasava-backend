use chrono::{DateTime, NaiveDate, Utc};
use chrono_tz::Asia::Kolkata;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sqlx::{FromRow, PgPool};

use crate::error::AppResult;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TaxComponentShare {
    pub code: String,
    pub name: String,
    pub share_bps: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaxSlabDto {
    pub code: String,
    pub tax_regime: String,
    pub label: String,
    pub rate_bps: i32,
    pub cess_bps: i32,
    pub components: Vec<TaxComponentShare>,
    pub is_default: bool,
    pub effective_from: Option<NaiveDate>,
    pub effective_to: Option<NaiveDate>,
    pub sort_order: i16,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RoundingModeRule {
    pub code: String,
    pub label: String,
    pub short_label: String,
    pub step_minor: i64,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RegistrationRule {
    pub label: String,
    pub short_label: String,
    pub document_type: String,
    pub document_title: String,
    pub collects_tax: bool,
    pub prefix: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct FloorplanLimits {
    pub max_seat_capacity: i16,
    pub max_service_charge_bps: i32,
    pub max_bulk_batch: i16,
    pub max_bulk_action_ids: usize,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct KdsLimits {
    pub warning_min: i16,
    pub warning_max: i16,
    pub overdue_min: i16,
    pub overdue_max: i16,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlatformRulesSnapshot {
    pub version: i64,
    pub tax_slabs: Vec<TaxSlabDto>,
    pub rules: Map<String, Value>,
}

#[derive(FromRow)]
struct TaxSlabRow {
    code: String,
    tax_regime: String,
    label: String,
    rate_bps: i32,
    cess_bps: i32,
    components: Value,
    is_default: bool,
    effective_from: Option<NaiveDate>,
    effective_to: Option<NaiveDate>,
    sort_order: i16,
    is_active: bool,
    updated_at: DateTime<Utc>,
}

#[derive(FromRow)]
struct PlatformRuleRow {
    rule_key: String,
    value: Value,
    version: i64,
    updated_at: DateTime<Utc>,
}

pub fn today_ist() -> NaiveDate {
    Utc::now().with_timezone(&Kolkata).date_naive()
}

pub fn validate_tax_components(rate_bps: i32, components: &[TaxComponentShare]) -> Result<(), String> {
    if !(0..=10_000).contains(&rate_bps) {
        return Err("Tax rate must be between 0% and 100% (0–10000 bps).".into());
    }
    if rate_bps == 0 {
        return Ok(());
    }
    if components.is_empty() {
        return Err("Non-zero tax slabs must define at least one component.".into());
    }
    let mut sum = 0i64;
    for c in components {
        if c.code.trim().is_empty() || c.name.trim().is_empty() {
            return Err("Each tax component requires a non-empty code and name.".into());
        }
        if c.share_bps <= 0 || c.share_bps > 10_000 {
            return Err("Each tax component share_bps must be between 1 and 10000.".into());
        }
        sum += c.share_bps as i64;
    }
    if sum != 10_000 {
        return Err(format!(
            "Tax component shares must sum to 10000 bps (100%), got {sum}."
        ));
    }
    Ok(())
}

/// Splits `tax_minor` (in paise) across configured component shares (summing to 10000 bps).
/// The last component absorbs any integer remainder paisa so the sum matches `tax_minor` exactly.
pub fn split_tax_by_components(
    tax_minor: i64,
    rate_bps: i32,
    components: &[TaxComponentShare],
) -> Vec<(String, String, i64, i64)> {
    if tax_minor == 0 || components.is_empty() {
        return Vec::new();
    }
    let total_share: i128 = components.iter().map(|c| c.share_bps.max(0) as i128).sum();
    if total_share <= 0 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(components.len());
    let mut remaining = tax_minor;
    let last_idx = components.len() - 1;
    for (idx, comp) in components.iter().enumerate() {
        let amt = if idx == last_idx {
            remaining
        } else {
            let share = ((tax_minor as i128 * comp.share_bps as i128) / total_share) as i64;
            remaining -= share;
            share
        };
        let comp_rate_bps = ((rate_bps as i128 * comp.share_bps as i128) / total_share) as i64;
        out.push((comp.code.clone(), comp.name.clone(), comp_rate_bps, amt));
    }
    out
}

impl PlatformRulesSnapshot {
    pub fn default_india() -> Self {
        let split_50_50 = vec![
            TaxComponentShare {
                code: "CGST".into(),
                name: "CGST".into(),
                share_bps: 5000,
            },
            TaxComponentShare {
                code: "SGST".into(),
                name: "SGST".into(),
                share_bps: 5000,
            },
        ];
        let tax_slabs = vec![
            TaxSlabDto {
                code: "GST_0".into(),
                tax_regime: "GST".into(),
                label: "0% (Exempt)".into(),
                rate_bps: 0,
                cess_bps: 0,
                components: vec![],
                is_default: false,
                effective_from: None,
                effective_to: None,
                sort_order: 1,
                is_active: true,
            },
            TaxSlabDto {
                code: "GST_5".into(),
                tax_regime: "GST".into(),
                label: "GST 5%".into(),
                rate_bps: 500,
                cess_bps: 0,
                components: split_50_50.clone(),
                is_default: true,
                effective_from: None,
                effective_to: None,
                sort_order: 2,
                is_active: true,
            },
            TaxSlabDto {
                code: "GST_12".into(),
                tax_regime: "GST".into(),
                label: "GST 12%".into(),
                rate_bps: 1200,
                cess_bps: 0,
                components: split_50_50.clone(),
                is_default: false,
                effective_from: None,
                effective_to: None,
                sort_order: 3,
                is_active: true,
            },
            TaxSlabDto {
                code: "GST_18".into(),
                tax_regime: "GST".into(),
                label: "GST 18%".into(),
                rate_bps: 1800,
                cess_bps: 0,
                components: split_50_50.clone(),
                is_default: false,
                effective_from: None,
                effective_to: None,
                sort_order: 4,
                is_active: true,
            },
            TaxSlabDto {
                code: "GST_28".into(),
                tax_regime: "GST".into(),
                label: "GST 28%".into(),
                rate_bps: 2800,
                cess_bps: 0,
                components: split_50_50,
                is_default: false,
                effective_from: None,
                effective_to: None,
                sort_order: 5,
                is_active: true,
            },
        ];

        let mut rules = Map::new();
        rules.insert("tax.default_sac_code".into(), json!("996331"));
        rules.insert(
            "billing.rounding_modes".into(),
            json!([
                {"code":"NEAREST_WHOLE","label":"Nearest ₹1 (Recommended)","short_label":"Nearest ₹1","step_minor":100},
                {"code":"NONE","label":"Exact paise (No rounding)","short_label":"Exact paise","step_minor":0}
            ]),
        );
        rules.insert("billing.invoice_rule46_max_length".into(), json!(16));
        rules.insert("billing.invoice_template_max_length".into(), json!(24));
        rules.insert(
            "catalog.tags".into(),
            json!([
                {"code":"JAIN","label":"Jain"},
                {"code":"VEGAN","label":"Vegan"},
                {"code":"SPICY","label":"Spicy"},
                {"code":"MILD","label":"Mild"},
                {"code":"GLUTEN_FREE","label":"Gluten Free"},
                {"code":"BESTSELLER","label":"Bestseller"},
                {"code":"CHEF_SPECIAL","label":"Chef Special"},
                {"code":"NEW","label":"New"},
                {"code":"CONTAINS_NUTS","label":"Contains Nuts"},
                {"code":"DAIRY","label":"Dairy"}
            ]),
        );
        rules.insert(
            "catalog.units".into(),
            json!(["pcs", "plate", "kg", "g", "l", "ml", "portion", "box"]),
        );
        rules.insert(
            "floorplan.limits".into(),
            json!({"max_seat_capacity":50,"max_service_charge_bps":2500,"max_bulk_batch":50,"max_bulk_action_ids":200}),
        );
        rules.insert(
            "kds.limits".into(),
            json!({"warning_min":1,"warning_max":240,"overdue_min":1,"overdue_max":360}),
        );
        rules.insert(
            "licensing.payment_modes".into(),
            json!(["UPI", "NEFT", "IMPS", "CARD", "CASH", "RAZORPAY", "ADMIN_COMP"]),
        );
        rules.insert(
            "inventory.wastage_reasons".into(),
            json!(["SPOILAGE", "OVER_PREP", "DROPPED", "EXPIRED", "STAFF_MEAL", "OTHER"]),
        );

        Self {
            version: 1,
            tax_slabs,
            rules,
        }
    }

    pub async fn load_from_db(pool: &PgPool) -> AppResult<Self> {
        let slab_rows = sqlx::query_as::<_, TaxSlabRow>(
            r#"
            SELECT code, tax_regime, label, rate_bps, cess_bps, components, is_default,
                   effective_from, effective_to, sort_order, is_active, updated_at
            FROM tax_slabs
            ORDER BY sort_order ASC, rate_bps ASC, code ASC
            "#,
        )
        .fetch_all(pool)
        .await?;

        let rule_rows = sqlx::query_as::<_, PlatformRuleRow>(
            "SELECT rule_key, value, version, updated_at FROM platform_rules ORDER BY rule_key ASC",
        )
        .fetch_all(pool)
        .await?;

        let mut max_ver = 1i64;
        let mut max_ts = 0i64;
        let mut tax_slabs = Vec::with_capacity(slab_rows.len());
        for r in slab_rows {
            max_ts = max_ts.max(r.updated_at.timestamp());
            let components: Vec<TaxComponentShare> =
                serde_json::from_value(r.components).unwrap_or_default();
            tax_slabs.push(TaxSlabDto {
                code: r.code,
                tax_regime: r.tax_regime,
                label: r.label,
                rate_bps: r.rate_bps,
                cess_bps: r.cess_bps,
                components,
                is_default: r.is_default,
                effective_from: r.effective_from,
                effective_to: r.effective_to,
                sort_order: r.sort_order,
                is_active: r.is_active,
            });
        }

        let mut rules = Map::new();
        for r in rule_rows {
            max_ver = max_ver.max(r.version);
            max_ts = max_ts.max(r.updated_at.timestamp());
            rules.insert(r.rule_key, r.value);
        }

        // Combined monotonically increasing token for ETag caching
        let version = max_ts.saturating_mul(1000).saturating_add(max_ver.max(1));

        Ok(Self {
            version,
            tax_slabs,
            rules,
        })
    }

    pub fn active_tax_slabs_on(&self, date_ist: NaiveDate) -> Vec<&TaxSlabDto> {
        self.tax_slabs
            .iter()
            .filter(|s| {
                s.is_active
                    && s.effective_from.is_none_or(|d| date_ist >= d)
                    && s.effective_to.is_none_or(|d| date_ist <= d)
            })
            .collect()
    }

    pub fn is_valid_gst_rate_bps(&self, bps: i32, date_ist: NaiveDate) -> bool {
        let active = self.active_tax_slabs_on(date_ist);
        if active.is_empty() {
            return (0..=10_000).contains(&bps);
        }
        active.iter().any(|s| s.rate_bps == bps)
    }

    pub fn default_sac_code(&self) -> String {
        self.rules
            .get("tax.default_sac_code")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("996331")
            .to_string()
    }

    pub fn rounding_modes(&self) -> Vec<RoundingModeRule> {
        self.rules
            .get("billing.rounding_modes")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_else(|| {
                vec![
                    RoundingModeRule {
                        code: "NEAREST_WHOLE".into(),
                        label: "Nearest ₹1".into(),
                        short_label: "Nearest ₹1".into(),
                        step_minor: 100,
                    },
                    RoundingModeRule {
                        code: "NONE".into(),
                        label: "Exact paise".into(),
                        short_label: "Exact paise".into(),
                        step_minor: 0,
                    },
                ]
            })
    }

    pub fn is_valid_rounding_mode(&self, code: &str) -> bool {
        let up = code.trim().to_ascii_uppercase();
        self.rounding_modes()
            .iter()
            .any(|m| m.code.eq_ignore_ascii_case(&up))
    }

    pub fn allowed_tags(&self) -> Vec<String> {
        self.rules
            .get("catalog.tags")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| {
                        x.as_str()
                            .or_else(|| x.get("code").and_then(|c| c.as_str()))
                            .map(|s| s.trim().to_ascii_uppercase())
                    })
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn allowed_units(&self) -> Vec<String> {
        self.rules
            .get("catalog.units")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.trim().to_ascii_lowercase()))
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_else(|| vec!["pcs".into()])
    }

    pub fn allowed_payment_modes(&self) -> Vec<String> {
        self.rules
            .get("licensing.payment_modes")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.trim().to_ascii_uppercase()))
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_else(|| {
                vec![
                    "UPI".into(),
                    "NEFT".into(),
                    "IMPS".into(),
                    "CARD".into(),
                    "CASH".into(),
                    "RAZORPAY".into(),
                    "ADMIN_COMP".into(),
                ]
            })
    }

    pub fn floorplan_limits(&self) -> FloorplanLimits {
        self.rules
            .get("floorplan.limits")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or(FloorplanLimits {
                max_seat_capacity: 50,
                max_service_charge_bps: 2500,
                max_bulk_batch: 50,
                max_bulk_action_ids: 200,
            })
    }

    pub fn kds_limits(&self) -> KdsLimits {
        self.rules
            .get("kds.limits")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or(KdsLimits {
                warning_min: 1,
                warning_max: 240,
                overdue_min: 1,
                overdue_max: 360,
            })
    }

    pub fn invoice_template_max_length(&self) -> usize {
        self.rules
            .get("billing.invoice_template_max_length")
            .and_then(|v| v.as_u64())
            .map(|n| n.clamp(4, 64) as usize)
            .unwrap_or(24)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_tax_evenly_unevenly_and_preserves_remainder_paisa() {
        let equal = vec![
            TaxComponentShare { code: "CGST".into(), name: "CGST".into(), share_bps: 5000 },
            TaxComponentShare { code: "SGST".into(), name: "SGST".into(), share_bps: 5000 },
        ];
        assert_eq!(
            split_tax_by_components(101, 500, &equal),
            vec![
                ("CGST".into(), "CGST".into(), 250, 50),
                ("SGST".into(), "SGST".into(), 250, 51),
            ]
        );

        let uneven = vec![
            TaxComponentShare { code: "A".into(), name: "A".into(), share_bps: 6000 },
            TaxComponentShare { code: "B".into(), name: "B".into(), share_bps: 4000 },
        ];
        assert_eq!(
            split_tax_by_components(100, 1000, &uneven),
            vec![
                ("A".into(), "A".into(), 600, 60),
                ("B".into(), "B".into(), 400, 40),
            ]
        );

        let single = vec![TaxComponentShare { code: "IGST".into(), name: "IGST".into(), share_bps: 10000 }];
        assert_eq!(
            split_tax_by_components(180, 1800, &single),
            vec![("IGST".into(), "IGST".into(), 1800, 180)]
        );
        assert!(validate_tax_components(500, &equal).is_ok());
        assert!(validate_tax_components(500, &[TaxComponentShare { code: "X".into(), name: "X".into(), share_bps: 4000 }]).is_err());
    }

    #[test]
    fn filters_effective_dated_tax_slabs() {
        let mut snap = PlatformRulesSnapshot::default_india();
        snap.tax_slabs.push(TaxSlabDto {
            code: "GST_3_FUTURE".into(),
            tax_regime: "GST".into(),
            label: "GST 3%".into(),
            rate_bps: 300,
            cess_bps: 0,
            components: vec![TaxComponentShare { code: "CGST".into(), name: "CGST".into(), share_bps: 5000 }, TaxComponentShare { code: "SGST".into(), name: "SGST".into(), share_bps: 5000 }],
            is_default: false,
            effective_from: Some(NaiveDate::from_ymd_opt(2027, 4, 1).unwrap()),
            effective_to: None,
            sort_order: 10,
            is_active: true,
        });
        assert!(!snap.is_valid_gst_rate_bps(300, NaiveDate::from_ymd_opt(2027, 3, 31).unwrap()));
        assert!(snap.is_valid_gst_rate_bps(300, NaiveDate::from_ymd_opt(2027, 4, 1).unwrap()));
    }
}
