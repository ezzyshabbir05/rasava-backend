use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;

#[derive(Debug, Serialize)]
struct ErrorBody {
    error: ErrorPayload,
}

#[derive(Debug, Serialize)]
struct ErrorPayload {
    code: &'static str,
    message: String,
}

#[derive(Debug)]
pub struct AppError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
}

impl AppError {
    pub fn bad_request(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            code,
            message: message.into(),
        }
    }

    pub fn unauthorized(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            code,
            message: message.into(),
        }
    }

    pub fn forbidden(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::FORBIDDEN,
            code,
            message: message.into(),
        }
    }

    pub fn not_found(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            code,
            message: message.into(),
        }
    }

    pub fn conflict(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::CONFLICT,
            code,
            message: message.into(),
        }
    }

    pub fn too_many_requests(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::TOO_MANY_REQUESTS,
            code,
            message: message.into(),
        }
    }

    pub fn internal(message: impl Into<String>) -> Self {
        let msg = message.into();
        tracing::error!("internal error: {msg}");
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "INTERNAL_ERROR",
            message: "An unexpected server error occurred".to_string(),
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
                },
            }),
        )
            .into_response()
    }
}

impl From<sqlx::Error> for AppError {
    fn from(err: sqlx::Error) -> Self {
        match &err {
            sqlx::Error::Database(db_err) => match db_err.code().as_deref() {
                Some("23505") => {
                    tracing::warn!("unique violation: {} ({:?})", db_err.message(), db_err.constraint());
                    Self::conflict("DUPLICATE_RESOURCE", "A record with this unique value already exists")
                }
                Some("23503") => {
                    tracing::warn!("fk violation: {} ({:?})", db_err.message(), db_err.constraint());
                    Self::bad_request("INVALID_REFERENCE", "Referenced resource does not exist")
                }
                Some("23514") => {
                    tracing::warn!("check constraint violation: {} ({:?})", db_err.message(), db_err.constraint());
                    Self::bad_request("INVALID_FIELD_VALUE", "One or more submitted values are invalid.")
                }
                Some("22001") => {
                    tracing::warn!("string truncation: {}", db_err.message());
                    Self::bad_request("VALUE_TOO_LONG", "One or more fields exceed the maximum allowed length.")
                }
                Some("22P02") => {
                    tracing::warn!("invalid syntax: {}", db_err.message());
                    Self::bad_request("INVALID_INPUT", "Invalid input format.")
                }
                _ => Self::internal(err.to_string()),
            },
            sqlx::Error::RowNotFound => Self::not_found("NOT_FOUND", "Resource not found"),
            _ => Self::internal(err.to_string()),
        }
    }
}

pub type AppResult<T> = Result<T, AppError>;
