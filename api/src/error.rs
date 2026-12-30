use axum::extract::rejection::JsonRejection;
use axum::extract::{FromRequest, Request};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Serialize)]
struct ErrorBody {
    error: ErrorPayload,
}

#[derive(Debug, Serialize)]
struct ErrorPayload {
    code: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    details: Option<Value>,
}

#[derive(Debug)]
pub struct AppError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
    pub details: Option<Value>,
}

/// JSON extractor that converts Axum plain-text deserialization rejections into standardized
/// JSON `AppError` envelopes so clients never crash trying to parse non-JSON `422` errors.
pub struct AppJson<T>(pub T);

impl<S, T> FromRequest<S> for AppJson<T>
where
    S: Send + Sync,
    T: DeserializeOwned,
{
    type Rejection = AppError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        match Json::<T>::from_request(req, state).await {
            Ok(Json(val)) => Ok(AppJson(val)),
            Err(rej) => {
                let status = match rej {
                    JsonRejection::JsonSyntaxError(_) => StatusCode::BAD_REQUEST,
                    JsonRejection::MissingJsonContentType(_) => StatusCode::UNSUPPORTED_MEDIA_TYPE,
                    JsonRejection::BytesRejection(_) => StatusCode::BAD_REQUEST,
                    _ => StatusCode::UNPROCESSABLE_ENTITY,
                };
                Err(AppError {
                    status,
                    code: "INVALID_REQUEST_BODY",
                    message: rej.body_text(),
                    details: None,
                })
            }
        }
    }
}

impl AppError {
    pub fn bad_request(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            code,
            message: message.into(),
            details: None,
        }
    }

    pub fn unauthorized(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            code,
            message: message.into(),
            details: None,
        }
    }

    pub fn forbidden(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::FORBIDDEN,
            code,
            message: message.into(),
            details: None,
        }
    }

    pub fn not_found(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            code,
            message: message.into(),
            details: None,
        }
    }

    pub fn conflict(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::CONFLICT,
            code,
            message: message.into(),
            details: None,
        }
    }

    pub fn too_many_requests(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::TOO_MANY_REQUESTS,
            code,
            message: message.into(),
            details: None,
        }
    }

    #[allow(dead_code)]
    pub fn service_unavailable(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::SERVICE_UNAVAILABLE,
            code,
            message: message.into(),
            details: None,
        }
    }

    pub fn upgrade_required(message: impl Into<String>, details: Value) -> Self {
        Self {
            status: StatusCode::UPGRADE_REQUIRED,
            code: "PROTOCOL_UPGRADE_REQUIRED",
            message: message.into(),
            details: Some(details),
        }
    }

    pub fn internal(message: impl Into<String>) -> Self {
        let msg = message.into();
        tracing::error!("internal error: {msg}");
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "INTERNAL_ERROR",
            message: "An unexpected server error occurred".to_string(),
            details: None,
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(ErrorBody {
                error: ErrorPayload {
                    code: self.code,
                    message: self.message,
                    details: self.details,
                },
            }),
        )
            .into_response()
    }
}

fn friendly_unique_violation(constraint: Option<&str>) -> (&'static str, &'static str) {
    match constraint {
        Some("users_email_key") => ("EMAIL_IN_USE", "An account with this email address already exists."),
        Some("tenants_code_key") => ("BUSINESS_CODE_IN_USE", "This business code is already in use."),
        Some("outlets_tenant_id_outlet_code_key") => ("OUTLET_CODE_IN_USE", "An outlet with this code already exists."),
        Some("idx_menu_items_outlet_short_code") => ("SHORT_CODE_IN_USE", "Another active dish already uses this short code."),
        Some("idx_menu_item_variations_outlet_short_code") => ("SHORT_CODE_IN_USE", "Another active variation already uses this short code."),
        Some("dining_tables_outlet_id_table_code_key") => ("TABLE_CODE_IN_USE", "A table with this code already exists in this outlet."),
        Some("floor_sections_outlet_id_name_key") | Some("idx_floor_sections_outlet_lower_name") => ("SECTION_NAME_IN_USE", "A dining area with this name already exists in this outlet."),
        Some("staff_members_outlet_id_username_key") => ("USERNAME_IN_USE", "This staff username is already taken in this outlet."),
        Some("staff_roles_tenant_id_name_key") => ("ROLE_NAME_IN_USE", "A role with this name already exists."),
        Some("idx_staff_roles_one_owner_per_tenant") => ("OWNER_ROLE_EXISTS", "This business already has an Owner role."),
        Some("idx_menu_item_variations_one_default") => ("DEFAULT_VARIATION_EXISTS", "Only one variation can be set as default."),
        Some("idx_payment_batches_unique_ref") => ("PAYMENT_REFERENCE_IN_USE", "This payment reference has already been recorded."),
        Some("idx_cash_shifts_one_open_per_outlet") => ("SHIFT_ALREADY_OPEN", "A cash shift is already open for this outlet."),
        Some("kitchen_stations_outlet_id_code_key") => ("STATION_CODE_IN_USE", "A kitchen station with this code already exists."),
        Some("cancellation_reasons_tenant_id_reason_key") => ("REASON_EXISTS", "This cancellation reason already exists."),
        Some("orders_outlet_id_order_number_key") => ("ORDER_NUMBER_CONFLICT", "An order with this number already exists."),
        Some("kitchen_order_tickets_outlet_id_kot_number_key") => ("KOT_NUMBER_CONFLICT", "A kitchen ticket with this number already exists."),
        Some("idx_menu_item_price_overrides_unique") => ("DUPLICATE_PRICE_OVERRIDE", "A price override for this combination already exists."),
        Some("idx_oms_active_pubkey") => ("TERMINAL_ALREADY_LINKED", "This computer is already linked to another outlet."),
        Some("outlet_master_stations_outlet_id_key") => ("TERMINAL_EXISTS", "This outlet already has a linked Host Terminal."),
        Some("license_plans_code_key") => ("PLAN_CODE_IN_USE", "A plan with this code already exists."),
        _ => ("DUPLICATE_RESOURCE", "A record with the same unique details already exists."),
    }
}

fn friendly_fk_violation(constraint: Option<&str>) -> (&'static str, &'static str) {
    match constraint {
        Some(c) if c.contains("category_id") => ("CATEGORY_IN_USE", "Cannot remove this category while dishes are still assigned to it."),
        Some(c) if c.contains("role_id") => ("ROLE_IN_USE", "Cannot remove this role while staff members are assigned to it."),
        Some(c) if c.contains("section_id") => ("INVALID_SECTION", "The selected dining area is no longer available."),
        Some(c) if c.contains("addon_group_id") => ("INVALID_ADDON_GROUP", "One or more add-on groups are no longer available."),
        Some(c) if c.contains("outlet_id") => ("INVALID_OUTLET", "The selected outlet could not be found."),
        _ => ("INVALID_REFERENCE", "A referenced item could not be found or is currently in use."),
    }
}

fn friendly_check_violation(constraint: Option<&str>) -> (&'static str, &'static str) {
    match constraint {
        Some(c) if c.contains("gstin") => ("INVALID_GSTIN", "Enter a valid 15-character GSTIN."),
        Some(c) if c.contains("gst_rate_bps") || c.contains("tax_rate_bps") => ("INVALID_GST_RATE", "Tax rate must be between 0% and 100%."),
        Some(c) if c.contains("pan_number") => ("INVALID_PAN", "Enter a valid 10-character PAN."),
        Some(c) if c.contains("fssai_number") => ("INVALID_FSSAI", "Enter a valid 14-digit FSSAI number."),
        Some(c) if c.contains("pincode") => ("INVALID_PINCODE", "Enter a valid 6-digit PIN code."),
        Some(c) if c.contains("max_select") => ("INVALID_SELECTION_LIMIT", "Maximum selection must be 0 (unlimited) or at least the minimum."),
        Some(c) if c.contains("seat_capacity") => ("INVALID_SEAT_CAPACITY", "Seat capacity is outside the allowed range."),
        Some(c) if c.contains("sc_consistency") || c.contains("service_charge_bps") => ("INVALID_SERVICE_CHARGE", "Service charge must be between 0% and 100% and 0% when disabled."),
        Some(c) if c.contains("code_normalized") => ("INVALID_TABLE_CODE", "Table code must be 1–16 uppercase characters."),
        Some(c) if c.contains("invoiced_quantity") => ("INVALID_QUANTITY", "Billed quantity cannot exceed ordered quantity."),
        Some(c) if c.contains("kds_overdue") => ("INVALID_PREP_THRESHOLDS", "Overdue threshold must be greater than or equal to the warning threshold."),
        Some(c) if c.contains("discount") => ("INVALID_DISCOUNT", "Discount value is outside the allowed range."),
        Some(c) if c.contains("price") || c.contains("amount") => ("INVALID_AMOUNT", "Amount must be zero or positive."),
        _ => ("INVALID_FIELD_VALUE", "One or more submitted values are outside the allowed range."),
    }
}

impl From<sqlx::Error> for AppError {
    fn from(err: sqlx::Error) -> Self {
        match &err {
            sqlx::Error::Database(db_err) => {
                let constraint = db_err.constraint();
                match db_err.code().as_deref() {
                    Some("23505") => {
                        tracing::warn!("unique violation: {} ({:?})", db_err.message(), constraint);
                        let (code, msg) = friendly_unique_violation(constraint);
                        Self::conflict(code, msg)
                    }
                    Some("23503") => {
                        tracing::warn!("fk violation: {} ({:?})", db_err.message(), constraint);
                        let (code, msg) = friendly_fk_violation(constraint);
                        Self::bad_request(code, msg)
                    }
                    Some("23514") => {
                        tracing::warn!("check constraint violation: {} ({:?})", db_err.message(), constraint);
                        let (code, msg) = friendly_check_violation(constraint);
                        Self::bad_request(code, msg)
                    }
                    Some("23502") => {
                        tracing::warn!("not-null violation: {}", db_err.message());
                        Self::bad_request("MISSING_REQUIRED_FIELD", "A required field is missing.")
                    }
                    Some("22001") => {
                        tracing::warn!("string truncation: {}", db_err.message());
                        Self::bad_request("VALUE_TOO_LONG", "One or more fields exceed the maximum allowed length.")
                    }
                    Some("22P02") => {
                        tracing::warn!("invalid syntax: {}", db_err.message());
                        Self::bad_request("INVALID_INPUT", "One or more values have an invalid format.")
                    }
                    _ => Self::internal(err.to_string()),
                }
            }
            sqlx::Error::RowNotFound => Self::not_found("NOT_FOUND", "The requested item could not be found."),
            _ => Self::internal(err.to_string()),
        }
    }
}

pub type AppResult<T> = Result<T, AppError>;
