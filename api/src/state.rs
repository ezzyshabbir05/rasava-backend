use chrono::Utc;
use serde::Serialize;
use sqlx::PgPool;
use std::sync::Arc;
use tokio::sync::{broadcast, RwLock};
use uuid::Uuid;

use crate::config::AppConfig;
use crate::services::rules::PlatformRulesSnapshot;

#[derive(Debug, Clone, Serialize)]
pub struct OutletEvent {
    pub outlet_id: Uuid,
    pub event_type: &'static str, // "LICENSE_UPDATED" | "OUTLET_UPDATED" | "STATION_REVOKED"
    pub ts: i64,
}

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub config: Arc<AppConfig>,
    pub outlet_events: broadcast::Sender<OutletEvent>,
    pub rules: Arc<RwLock<PlatformRulesSnapshot>>,
}

impl AppState {
    pub fn notify_outlet(&self, outlet_id: Uuid, event_type: &'static str) {
        let _ = self.outlet_events.send(OutletEvent {
            outlet_id,
            event_type,
            ts: Utc::now().timestamp(),
        });
    }
}
