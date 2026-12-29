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
    // Orders & Floor
    PermissionDef {
        code: "pos.order",
        category: "Orders & Floor",
        label: "Take & edit orders",
        description: "Seat tables, create orders, edit unsent items, and fire KOTs.",
        is_dangerous: false,
    },
    PermissionDef {
        code: "pos.settle",
        category: "Orders & Floor",
        label: "Settle & bill orders",
        description: "Generate invoices and record cash, UPI, card, or credit payments.",
        is_dangerous: false,
    },
    PermissionDef {
        code: "pos.reprint",
        category: "Orders & Floor",
        label: "Reprint settled bills",
        description: "Reprint an invoice that has already been printed once.",
        is_dangerous: false,
    },
    PermissionDef {
        code: "pos.reopen",
        category: "Orders & Floor",
        label: "Reopen closed orders",
        description: "Reopen a closed or billed order to modify items or billing.",
        is_dangerous: true,
    },
    // Discounts & Voids
    PermissionDef {
        code: "pos.discount",
        category: "Discounts & Voids",
        label: "Apply discounts",
        description: "Apply discounts up to this role's maximum discount percentage.",
        is_dangerous: true,
    },
    PermissionDef {
        code: "pos.comp",
        category: "Discounts & Voids",
        label: "Mark complimentary",
        description: "Mark ordered items as complimentary (zero-charge).",
        is_dangerous: true,
    },
    PermissionDef {
        code: "pos.void_item",
        category: "Discounts & Voids",
        label: "Void KOT / order items",
        description: "Cancel items already sent to the kitchen up to this role's void limit.",
        is_dangerous: true,
    },
    PermissionDef {
        code: "pos.cancel_bill",
        category: "Discounts & Voids",
        label: "Cancel unpaid invoices",
        description: "Cancel an invoice before final payment is recorded.",
        is_dangerous: true,
    },
    PermissionDef {
        code: "pos.refund",
        category: "Discounts & Voids",
        label: "Issue refunds & credit notes",
        description: "Refund settled invoices and generate credit notes.",
        is_dangerous: true,
    },
    // Kitchen (KDS)
    PermissionDef {
        code: "kds.manage",
        category: "Kitchen (KDS)",
        label: "Update kitchen tickets",
        description: "Advance KOT status through Preparing, Ready, and Served.",
        is_dangerous: false,
    },
    // Guests
    PermissionDef {
        code: "customers.manage",
        category: "Guests",
        label: "Manage customers & khata",
        description: "Create/edit customer profiles and record khata repayments.",
        is_dangerous: false,
    },
    PermissionDef {
        code: "reservations.manage",
        category: "Guests",
        label: "Manage reservations & waitlist",
        description: "Add, update, seat, or cancel table bookings and waitlist entries.",
        is_dangerous: false,
    },
    // Menu & Inventory
    PermissionDef {
        code: "menu.manage",
        category: "Menu & Inventory",
        label: "Toggle stock & manage menu",
        description: "Mark dishes, variations, or add-ons out of stock on the terminal.",
        is_dangerous: false,
    },
    PermissionDef {
        code: "inventory.manage",
        category: "Menu & Inventory",
        label: "Adjust stock & wastage",
        description: "Record stock adjustments and kitchen wastage entries locally.",
        is_dangerous: false,
    },
    // Operations & Reports
    PermissionDef {
        code: "reports.view",
        category: "Operations & Reports",
        label: "View outlet reports & shifts",
        description: "Open POS reports, active shifts, and Z-report previews.",
        is_dangerous: false,
    },
    PermissionDef {
        code: "settings.manage",
        category: "Operations & Reports",
        label: "Manage terminal settings",
        description: "Configure printers, LAN terminal pairing, and device preferences.",
        is_dangerous: true,
    },
];

pub const ALL_PERMISSION_CODES: &[&str] = &[
    "pos.order",
    "pos.settle",
    "pos.reprint",
    "pos.reopen",
    "pos.discount",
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
