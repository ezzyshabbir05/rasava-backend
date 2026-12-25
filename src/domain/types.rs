use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Generates a deterministic, time-ordered UUIDv7 for both PostgreSQL 19 and future SQLite.
#[inline]
pub fn new_id() -> Uuid {
    Uuid::now_v7()
}

/// Default production API endpoint (used across dev and prod unless explicitly overridden).
pub const DEFAULT_API_BASE_URL: &str = "https://api.rasava.in";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum UserRole {
    SuperAdmin,
    SupportAdmin,
    TenantOwner,
    TenantManager,
    OutletManager,
    Cashier,
}

impl UserRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::SuperAdmin => "SUPER_ADMIN",
            Self::SupportAdmin => "SUPPORT_ADMIN",
            Self::TenantOwner => "TENANT_OWNER",
            Self::TenantManager => "TENANT_MANAGER",
            Self::OutletManager => "OUTLET_MANAGER",
            Self::Cashier => "CASHIER",
        }
    }

    pub fn is_platform_admin(&self) -> bool {
        matches!(self, Self::SuperAdmin | Self::SupportAdmin)
    }

    pub fn is_super_admin(&self) -> bool {
        matches!(self, Self::SuperAdmin)
    }

    pub fn can_manage_outlet_devices(&self) -> bool {
        matches!(
            self,
            Self::SuperAdmin
                | Self::SupportAdmin
                | Self::TenantOwner
                | Self::TenantManager
                | Self::OutletManager
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum LicenseStatus {
    PendingActivation,
    Active,
    GracePeriod,
    Expired,
    Suspended,
    Cancelled,
}

impl LicenseStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::PendingActivation => "PENDING_ACTIVATION",
            Self::Active => "ACTIVE",
            Self::GracePeriod => "GRACE_PERIOD",
            Self::Expired => "EXPIRED",
            Self::Suspended => "SUSPENDED",
            Self::Cancelled => "CANCELLED",
        }
    }

    /// True if the outlet is allowed to generate Sync Codes and pair/use Client PCs.
    pub fn allows_pos_access(&self) -> bool {
        matches!(self, Self::Active | Self::GracePeriod)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DeviceRole {
    MasterPc,
    SecondaryPc,
    Captain,
    Kds,
}

impl DeviceRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::MasterPc => "MASTER_PC",
            Self::SecondaryPc => "SECONDARY_PC",
            Self::Captain => "CAPTAIN",
            Self::Kds => "KDS",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DeviceStatus {
    Active,
    Revoked,
    Unlinked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SyncCodeStatus {
    Active,
    Used,
    Expired,
    Revoked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BillingCycle {
    Monthly,
    Quarterly,
    Yearly,
    Custom,
}
