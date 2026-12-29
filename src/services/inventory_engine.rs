use std::collections::{BTreeMap, HashMap, HashSet};
use uuid::Uuid;

pub const MAX_RECIPE_DEPTH: usize = 5;

/// Converts `input_qty_th` (thousandths of `unit_code`) to thousandths of base unit using `factor_to_base_th`.
/// Example: `2.5 kg` (`2500`) × `factor_to_base_th = 1000` (1 kg = 1000 g) => `2500` × `1000` / `1000` = `2500` g?
/// Convention: `factor_to_base_th` is thousandths of base unit per 1 unit (e.g. `1 kg = 1000 g` -> `1_000_000`; `1 g = 1 g` -> `1_000`).
pub fn convert_to_base_th(input_qty_th: i64, factor_to_base_th: i64) -> i64 {
    if input_qty_th <= 0 || factor_to_base_th <= 0 {
        return 0;
    }
    ((input_qty_th as i128 * factor_to_base_th as i128 + 500) / 1000) as i64
}

/// Computes moving weighted-average cost in milli-paise per 1 base unit.
pub fn compute_wac_mp(
    existing_stock_th: i64,
    existing_avg_mp: i64,
    added_base_th: i64,
    added_cost_minor: i64,
) -> i64 {
    if added_base_th <= 0 {
        return existing_avg_mp.max(0);
    }
    let added_unit_mp = ((added_cost_minor as i128 * 1_000_000) / added_base_th as i128).max(0);
    if existing_stock_th <= 0 {
        return added_unit_mp as i64;
    }
    let total_stock = existing_stock_th as i128 + added_base_th as i128;
    let existing_val = (existing_stock_th as i128 * existing_avg_mp as i128) / 1000;
    let new_val = existing_val + (added_cost_minor as i128 * 1000);
    ((new_val * 1000) / total_stock).max(0) as i64
}

/// Gross consumption accounting for prep/trim yield loss (`yield_loss_bps` in 0..=9000).
/// `gross = net / (1 - yield_loss_pct)`.
pub fn apply_yield_loss_th(net_base_th: i64, yield_loss_bps: i32) -> i64 {
    if net_base_th <= 0 {
        return 0;
    }
    let bps = yield_loss_bps.clamp(0, 9000) as i128;
    let denom = 10_000 - bps;
    ((net_base_th as i128 * 10_000 + denom / 2) / denom) as i64
}

/// Computes cost in paise (minor units) for `base_qty_th` thousandths at `avg_unit_cost_mp`.
pub fn cost_minor_from_mp(base_qty_th: i64, avg_unit_cost_mp: i64) -> i64 {
    if base_qty_th <= 0 || avg_unit_cost_mp <= 0 {
        return 0;
    }
    ((base_qty_th as i128 * avg_unit_cost_mp as i128 + 500_000) / 1_000_000) as i64
}

/// Computes price variance in basis points relative to `baseline_mp`.
pub fn price_variance_bps(new_unit_cost_mp: i64, baseline_mp: i64) -> i32 {
    if baseline_mp <= 0 || new_unit_cost_mp <= 0 {
        return 0;
    }
    (((new_unit_cost_mp as i128 - baseline_mp as i128) * 10_000) / baseline_mp as i128)
        .clamp(-100_000, 100_000) as i32
}

#[derive(Debug, Clone)]
pub struct DagRecipeLine {
    pub inventory_item_id: Uuid,
    pub base_qty_th: i64,
    pub yield_loss_bps: i32,
}

#[derive(Debug, Clone)]
pub struct DagRecipe {
    pub yield_qty_th: i64,
    pub lines: Vec<DagRecipeLine>,
}

/// Returns true if adding/updating a recipe for `owner_item_id` using `new_lines` introduces a cycle
/// or exceeds `MAX_RECIPE_DEPTH` in the `INVENTORY_ITEM` recipe graph.
pub fn would_create_recipe_cycle(
    owner_item_id: Uuid,
    new_lines: &[Uuid],
    existing_subrecipes: &HashMap<Uuid, Vec<Uuid>>,
) -> bool {
    fn dfs(
        node: Uuid,
        target: Uuid,
        graph: &HashMap<Uuid, Vec<Uuid>>,
        depth: usize,
        visiting: &mut HashSet<Uuid>,
    ) -> bool {
        if node == target || depth > MAX_RECIPE_DEPTH {
            return true;
        }
        if !visiting.insert(node) {
            return true;
        }
        if let Some(children) = graph.get(&node) {
            for &ch in children {
                if dfs(ch, target, graph, depth + 1, visiting) {
                    return true;
                }
            }
        }
        visiting.remove(&node);
        false
    }

    let mut visiting = HashSet::new();
    for &dep in new_lines {
        if dfs(dep, owner_item_id, existing_subrecipes, 1, &mut visiting) {
            return true;
        }
    }
    false
}

/// Recursively expands a recipe (`sold_qty_th` against `yield_qty_th`) down to leaf inventory items.
/// If a child item is a `SEMI_FINISHED` item with its own sub-recipe in `subrecipes`, it expands recursively
/// (up to `MAX_RECIPE_DEPTH`). Otherwise it accumulates directly into the output map.
pub fn expand_recipe_dag(
    recipe: &DagRecipe,
    needed_qty_th: i64,
    subrecipes: &HashMap<Uuid, DagRecipe>,
) -> BTreeMap<Uuid, i64> {
    fn walk(
        rec: &DagRecipe,
        qty_th: i64,
        subrecipes: &HashMap<Uuid, DagRecipe>,
        depth: usize,
        out: &mut BTreeMap<Uuid, i64>,
    ) {
        if qty_th <= 0 || rec.yield_qty_th <= 0 {
            return;
        }
        let yield_i = rec.yield_qty_th as i128;
        for ln in &rec.lines {
            let gross_per_yield = apply_yield_loss_th(ln.base_qty_th, ln.yield_loss_bps);
            let req_th = ((gross_per_yield as i128 * qty_th as i128 + yield_i / 2) / yield_i) as i64;
            if req_th <= 0 {
                continue;
            }
            if depth < MAX_RECIPE_DEPTH
                && let Some(sub) = subrecipes.get(&ln.inventory_item_id)
                && !sub.lines.is_empty()
            {
                walk(sub, req_th, subrecipes, depth + 1, out);
            } else {
                *out.entry(ln.inventory_item_id).or_insert(0) += req_th;
            }
        }
    }

    let mut out = BTreeMap::new();
    walk(recipe, needed_qty_th, subrecipes, 0, &mut out);
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AvtBreakdown {
    pub actual_usage_th: i64,
    pub theoretical_usage_th: i64,
    pub logged_wastage_th: i64,
    pub unexplained_variance_th: i64,
    pub unexplained_variance_minor: i64,
}

/// Computes Actual vs Theoretical (AvT) variance decomposing wastage from unexplained shrinkage.
/// Positive `unexplained_variance_th` = more stock disappeared than recipes + waste explain (theft / over-portioning).
pub fn compute_avt(
    opening_th: i64,
    inward_net_th: i64,
    closing_counted_th: i64,
    theoretical_usage_th: i64,
    logged_wastage_th: i64,
    avg_unit_cost_mp: i64,
) -> AvtBreakdown {
    let actual_usage_th = opening_th + inward_net_th - closing_counted_th;
    let unexplained_variance_th = actual_usage_th - theoretical_usage_th - logged_wastage_th;
    let unexplained_variance_minor = cost_minor_from_mp(unexplained_variance_th.abs(), avg_unit_cost_mp)
        * unexplained_variance_th.signum();
    AvtBreakdown {
        actual_usage_th,
        theoretical_usage_th,
        logged_wastage_th,
        unexplained_variance_th,
        unexplained_variance_minor,
    }
}

#[derive(Debug, Clone)]
pub struct ParItemState {
    pub item_id: Uuid,
    pub supplier_id: Option<Uuid>,
    pub current_stock_th: i64,
    pub on_order_th: i64,
    pub reorder_level_th: i64,
    pub par_level_th: i64,
}

/// Returns `(supplier_id, item_id, suggested_order_base_th)` for items at/below reorder point.
pub fn compute_auto_po_deficits(items: &[ParItemState]) -> BTreeMap<Option<Uuid>, Vec<(Uuid, i64)>> {
    let mut grouped: BTreeMap<Option<Uuid>, Vec<(Uuid, i64)>> = BTreeMap::new();
    for it in items {
        let projected = it.current_stock_th + it.on_order_th;
        if projected <= it.reorder_level_th && it.par_level_th > projected {
            let need = it.par_level_th - projected;
            grouped.entry(it.supplier_id).or_default().push((it.item_id, need));
        }
    }
    grouped
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unit_conversion_and_wac_math() {
        // 2.5 kg * factor(1 kg = 1000 g -> 1_000_000) = 2_500_000 (2500 g in thousandths)
        assert_eq!(convert_to_base_th(2500, 1_000_000), 2_500_000);
        // Existing 1000 g @ ₹10/kg (10_000 mp/g), add 1000 g @ ₹20/kg (20_000 paise -> 2000000 / 1000000)
        // Existing 1000 th (1 base) @ 100_000 mp + add 1000 th @ 2000 paise -> WAC = (100+2000)/2...
        // Using clean numbers: 1000 base_th @ 100_000 mp (₹1/base) + 1000 base_th @ 300 paise (₹3/base) => ₹2/base (200_000 mp)
        assert_eq!(compute_wac_mp(1000, 100_000, 1000, 300), 200_000);
        // Negative stock resets WAC cleanly to incoming cost
        assert_eq!(compute_wac_mp(-500, 100_000, 1000, 300), 300_000);
        // Yield loss 20% on 800 -> 1000
        assert_eq!(apply_yield_loss_th(800, 2000), 1000);
        assert_eq!(price_variance_bps(115_000, 100_000), 1500);
    }

    #[test]
    fn dag_cycle_detection_and_recursive_expansion() {
        let raw_tomato = Uuid::now_v7();
        let raw_butter = Uuid::now_v7();
        let semi_gravy = Uuid::now_v7();
        let semi_base = Uuid::now_v7();

        let mut graph = HashMap::new();
        graph.insert(semi_gravy, vec![semi_base, raw_butter]);
        assert!(would_create_recipe_cycle(semi_base, &[semi_gravy], &graph));
        assert!(!would_create_recipe_cycle(semi_base, &[raw_tomato], &graph));

        let mut subrecipes = HashMap::new();
        subrecipes.insert(
            semi_gravy,
            DagRecipe {
                yield_qty_th: 1000, // yields 1 L
                lines: vec![
                    DagRecipeLine { inventory_item_id: raw_tomato, base_qty_th: 500, yield_loss_bps: 0 },
                    DagRecipeLine { inventory_item_id: raw_butter, base_qty_th: 100, yield_loss_bps: 0 },
                ],
            },
        );
        let dish = DagRecipe {
            yield_qty_th: 1000,
            lines: vec![DagRecipeLine {
                inventory_item_id: semi_gravy,
                base_qty_th: 200, // 0.2 L per dish
                yield_loss_bps: 0,
            }],
        };
        let expanded = expand_recipe_dag(&dish, 5000, &subrecipes); // 5 dishes -> 1 L gravy
        assert_eq!(expanded.get(&raw_tomato), Some(&500));
        assert_eq!(expanded.get(&raw_butter), Some(&100));
        assert!(!expanded.contains_key(&semi_gravy));
    }

    #[test]
    fn avt_variance_and_auto_po_deficits() {
        // Opening 10000, inward 5000, closing 9000 => actual = 6000
        // Theoretical 5000, logged wastage 400 => unexplained = 600 (positive = shrinkage)
        let avt = compute_avt(10_000, 5_000, 9_000, 5_000, 400, 1_000_000);
        assert_eq!(avt.actual_usage_th, 6_000);
        assert_eq!(avt.unexplained_variance_th, 600);
        assert_eq!(avt.unexplained_variance_minor, 600);

        let sup = Uuid::now_v7();
        let a = Uuid::now_v7();
        let b = Uuid::now_v7();
        let deficits = compute_auto_po_deficits(&[
            ParItemState { item_id: a, supplier_id: Some(sup), current_stock_th: 100, on_order_th: 50, reorder_level_th: 200, par_level_th: 1000 },
            ParItemState { item_id: b, supplier_id: Some(sup), current_stock_th: 500, on_order_th: 0, reorder_level_th: 200, par_level_th: 1000 },
        ]);
        assert_eq!(deficits.get(&Some(sup)).unwrap(), &vec![(a, 850)]);
    }
}
