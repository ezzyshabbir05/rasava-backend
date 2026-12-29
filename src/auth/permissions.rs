use std::collections::HashSet;

use serde::Serialize;

use crate::error::{AppError, AppResult};

/// Canonical descriptor for every POS permission code in Rasava.
/// Shared by backend validation, tenant starter seeding, POS bridge enforcement,
/// and the Web Roles & Permissions editor.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct PermissionDef {
    pub code: &'static str,
    pub category: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub is_dangerous: bool,
}

pub const PERMISSION_REGISTRY: &[PermissionDef] = &[
    // Floor Matrix & Checks
    PermissionDef {
        code: "pos.order",
        category: "Floor Matrix & Checks",
        label: "Manage guest checks",
        description: "Seat tables, open guest checks, edit unsent dishes, and fire prep tickets.",
        is_dangerous: false,
    },
    PermissionDef {
        code: "pos.settle",
        category: "Floor Matrix & Checks",
        label: "Issue & settle tax invoices",
        description: "Generate tax invoices and record cash, UPI, card, or house credit payments.",
        is_dangerous: false,
    },
    PermissionDef {
        code: "pos.reprint",
        category: "Floor Matrix & Checks",
        label: "Reprint tax invoices",
        description: "Reprint a tax invoice that has already been printed once.",
        is_dangerous: false,
    },
    PermissionDef {
        code: "pos.reopen",
        category: "Floor Matrix & Checks",
        label: "Reopen billed unpaid check",
        description: "Reopen a billed unpaid check or perform a pre-day-close tender correction.",
        is_dangerous: true,
    },
    // Discounts, Voids & Refunds
    PermissionDef {
        code: "pos.discount",
        category: "Discounts, Voids & Refunds",
        label: "Apply discounts",
        description: "Apply discounts up to this role's maximum discount percentage.",
        is_dangerous: true,
    },
    PermissionDef {
        code: "pos.waive_charge",
        category: "Discounts, Voids & Refunds",
        label: "Waive or remove check charges",
        description: "Remove optional charges or waive packing and order-level charges before billing.",
        is_dangerous: true,
    },
    PermissionDef {
        code: "pos.comp",
        category: "Discounts, Voids & Refunds",
        label: "Mark complimentary",
        description: "Mark ordered dishes as complimentary (zero-charge).",
        is_dangerous: true,
    },
    PermissionDef {
        code: "pos.void_item",
        category: "Discounts, Voids & Refunds",
        label: "Void fired dishes",
        description: "Void dishes already sent to the kitchen up to this role's void limit.",
        is_dangerous: true,
    },
    PermissionDef {
        code: "pos.cancel_bill",
        category: "Discounts, Voids & Refunds",
        label: "Cancel unpaid invoices",
        description: "Cancel an unpaid tax invoice while preserving its sequential number.",
        is_dangerous: true,
    },
    PermissionDef {
        code: "pos.refund",
        category: "Discounts, Voids & Refunds",
        label: "Issue credit notes",
        description: "Refund settled tax invoices by issuing GST credit notes.",
        is_dangerous: true,
    },
    // Kitchen Pass
    PermissionDef {
        code: "kds.manage",
        category: "Kitchen Pass",
        label: "Update prep tickets",
        description: "Advance prep ticket status through Preparing, Ready, and Served.",
        is_dangerous: false,
    },
    // Hospitality
    PermissionDef {
        code: "customers.manage",
        category: "Hospitality",
        label: "Manage guests & house credit",
        description: "Create/edit guest profiles and record house credit (khata) repayments.",
        is_dangerous: false,
    },
    PermissionDef {
        code: "reservations.manage",
        category: "Hospitality",
        label: "Manage bookings & wait queue",
        description: "Add, update, seat, or cancel table bookings and wait queue entries.",
        is_dangerous: false,
    },
    // Menu Studio & Stock
    PermissionDef {
        code: "menu.manage",
        category: "Menu Studio & Stock",
        label: "Manage dish availability",
        description: "Mark dishes, variations, or add-ons out of stock on the terminal.",
        is_dangerous: false,
    },
    PermissionDef {
        code: "inventory.manage",
        category: "Menu Studio & Stock",
        label: "Adjust stock & wastage",
        description: "Record stock adjustments and kitchen wastage entries locally.",
        is_dangerous: false,
    },
    // Insights & Terminal Setup
    PermissionDef {
        code: "reports.view",
        category: "Insights & Terminal Setup",
        label: "View revenue insights & shifts",
        description: "Open revenue insights, shift drawers (X-Close), and fiscal day-close previews.",
        is_dangerous: false,
    },
    PermissionDef {
        code: "settings.manage",
        category: "Insights & Terminal Setup",
        label: "Manage terminal setup",
        description: "Configure printers, node terminal linking, and host terminal preferences.",
        is_dangerous: true,
    },
];

pub const ALL_PERMISSION_CODES: &[&str] = &[
    "pos.order",
    "pos.settle",
    "pos.reprint",
    "pos.reopen",
    "pos.discount",
    "pos.waive_charge",
    "pos.comp",
    "pos.void_item",
    "pos.cancel_bill",
    "pos.refund",
    "kds.manage",
    "customers.manage",
    "reservations.manage",
    "menu.manage",
    "inventory.manage",
    "reports.view",
    "settings.manage",
];

pub fn is_valid_permission(code: &str) -> bool {
    ALL_PERMISSION_CODES.contains(&code)
}

/// Normalizes, deduplicates, and validates permission codes against the canonical registry.
pub fn validate_permission_codes(codes: &[String]) -> AppResult<Vec<String>> {
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(codes.len());
    for raw in codes {
        let code = raw.trim().to_ascii_lowercase();
        if code.is_empty() {
            continue;
        }
        if !is_valid_permission(&code) {
            return Err(AppError::bad_request(
                "INVALID_PERMISSION",
                format!("Unknown permission code: '{code}'."),
            ));
        }
        if seen.insert(code.clone()) {
            out.push(code);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_and_code_list_stay_in_sync() {
        let reg: Vec<&str> = PERMISSION_REGISTRY.iter().map(|p| p.code).collect();
        assert_eq!(reg, ALL_PERMISSION_CODES);
    }

    #[test]
    fn validate_permission_codes_dedupes_and_rejects_unknown() {
        let ok = validate_permission_codes(&[
            "pos.order".into(),
            "POS.ORDER".into(),
            "pos.settle".into(),
        ])
        .unwrap();
        assert_eq!(ok, vec!["pos.order", "pos.settle"]);

        assert!(validate_permission_codes(&["pos.bill".into()]).is_err());
        assert!(validate_permission_codes(&["*".into()]).is_err());
    }
}
