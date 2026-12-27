#!/usr/bin/env bash
set -euo pipefail

# =====================================================================
# Rasava POS Backend — Dev Full Reset & Rich Seed Script
# Wipes the PostgreSQL 19 volume, rebuilds `rasava-api`, runs clean
# migrations, re-bootstraps SUPER_ADMIN, and seeds a complete demo
# environment via the real REST API:
#   • Flagship restaurant & outlet (setup completed, GSTIN, FSSAI, billing rules)
#   • 3 floor sections & 16 dining tables (Main Hall, AC Dining, Rooftop Patio)
#   • 4 POS staff accounts (manager1, biller1, captain1, chef1) + Owner POS user
#   • 3 variation templates, 4 add-on groups, 9 categories (incl. subcategory + schedule)
#   • 23 menu items: Veg/Non-Veg/Egg, variations, variation add-ons, price overrides,
#     combos, open-price, packaged (GST 18%), weight-based, and temporarily unavailable
#   • Optional 2nd outlet ("Rasava Indiranagar Cafe") cloned from Outlet #1 with its
#     own café seating (C1–C6) so multi-outlet switching & HO views work immediately
#
# Optional env overrides:
#   ALLOW_RESET=1                Skip interactive RESET prompt (same as --yes)
#   SKIP_SEED=1                  Skip all demo seeding
#   SEED_DEMO_DATA=0             Onboard restaurant only (skip tables/menu/staff)
#   SEED_SECOND_OUTLET=0         Skip creating the 2nd demo outlet
#   SEED_COMPLETE_OWNER_SETUP=1  Also complete owner first-login setup (uses SEED_OWNER_PASSWORD)
#   SEED_OWNER_PASSWORD=...      Permanent password when SEED_COMPLETE_OWNER_SETUP=1
#   SEED_BUSINESS_NAME, SEED_OWNER_NAME, SEED_OWNER_EMAIL, SEED_OWNER_PHONE,
#   SEED_CITY, SEED_STATE, SEED_PLAN_CODE
#
# Usage (from /opt/rasava on VPS):
#   chmod +x reset-dev.sh
#   ./reset-dev.sh          # interactive confirmation
#   ./reset-dev.sh --yes    # skip confirmation prompt
# =====================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

AUTO_YES=0
if [[ "${1:-}" == "--yes" || "${1:-}" == "-y" || "${ALLOW_RESET:-0}" == "1" ]]; then
  AUTO_YES=1
fi

if [[ ! -f ".env" ]]; then
  echo "ERROR: ${SCRIPT_DIR}/.env not found. Aborting." >&2
  exit 1
fi

read_env_var() {
  local key="$1"
  local line
  line="$(grep -E "^${key}=" .env | tail -n 1 || true)"
  if [[ -n "$line" ]]; then
    local val="${line#*=}"
    val="${val%$'\r'}"
    if [[ "$val" =~ ^\"(.*)\"$ || "$val" =~ ^\'(.*)\'$ ]]; then
      val="${BASH_REMATCH[1]}"
    fi
    printf '%s' "$val"
  fi
}

if [[ "$AUTO_YES" -ne 1 ]]; then
  echo "WARNING: This will PERMANENTLY DELETE all data in PostgreSQL volume 'pg19_data'"
  echo "         and rebuild/restart rasava-pg19 + rasava-api."
  read -r -p "Type 'RESET' to continue: " CONFIRM
  if [[ "$CONFIRM" != "RESET" ]]; then
    echo "Aborted."
    exit 1
  fi
fi

echo "[1/6] Stopping stack and deleting PostgreSQL volume..."
docker compose down -v --remove-orphans

echo "[2/6] Rebuilding and starting rasava-pg19 + rasava-api..."
docker compose up -d --build

echo "[3/6] Waiting for rasava-api healthcheck..."
for i in $(seq 1 30); do
  STATUS="$(docker inspect --format '{{.State.Health.Status}}' rasava-api 2>/dev/null || echo 'starting')"
  if [[ "$STATUS" == "healthy" ]]; then
    echo "      rasava-api is healthy."
    break
  fi
  if [[ "$i" -eq 30 ]]; then
    echo "ERROR: rasava-api did not become healthy in time (last status: ${STATUS})." >&2
    docker logs --tail 40 rasava-api >&2 || true
    exit 1
  fi
  sleep 2
done

echo "[4/6] Verifying API readiness..."
docker exec rasava-api curl -fsS http://127.0.0.1:8080/readyz
echo ""

if [[ "${SKIP_SEED:-0}" == "1" ]]; then
  echo "[5/6] SKIP_SEED=1 set — skipping demo seed."
  docker compose ps
  exit 0
fi

ADMIN_EMAIL="$(read_env_var BOOTSTRAP_ADMIN_EMAIL)"
ADMIN_PASSWORD="$(read_env_var BOOTSTRAP_ADMIN_PASSWORD)"
if [[ -z "$ADMIN_EMAIL" || -z "$ADMIN_PASSWORD" ]]; then
  echo "WARNING: BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PASSWORD not set; skipping demo seed."
  docker compose ps
  exit 0
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "ERROR: python3 is required on the host to run structured demo seeding." >&2
  echo "       Install python3 or re-run with SKIP_SEED=1." >&2
  exit 1
fi

export ADMIN_EMAIL
export ADMIN_PASSWORD
export SEED_DEMO_DATA="${SEED_DEMO_DATA:-1}"
export SEED_SECOND_OUTLET="${SEED_SECOND_OUTLET:-1}"
export SEED_COMPLETE_OWNER_SETUP="${SEED_COMPLETE_OWNER_SETUP:-0}"
export SEED_OWNER_PASSWORD="${SEED_OWNER_PASSWORD:-Rasava@1234}"
export SEED_BUSINESS_NAME="${SEED_BUSINESS_NAME:-Rasava Demo Kitchen}"
export SEED_OWNER_NAME="${SEED_OWNER_NAME:-Demo Owner}"
export SEED_OWNER_EMAIL="${SEED_OWNER_EMAIL:-owner@rasava.in}"
export SEED_OWNER_PHONE="${SEED_OWNER_PHONE:-9876543210}"
export SEED_CITY="${SEED_CITY:-Bengaluru}"
export SEED_STATE="${SEED_STATE:-Karnataka}"
export SEED_PLAN_CODE="${SEED_PLAN_CODE:-YEARLY}"

python3 - <<'PYEOF'
import json
import os
import subprocess
import sys

BASE = "http://127.0.0.1:8080"
GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"


def make_valid_gstin(prefix14: str) -> str:
    """Computes official GSTN mod-36 check digit for a 14-char GSTIN prefix."""
    total = 0
    for idx, ch in enumerate(prefix14):
        val = GSTIN_CHARS.index(ch)
        factor = 1 if idx % 2 == 0 else 2
        prod = val * factor
        total += (prod // 36) + (prod % 36)
    return prefix14 + GSTIN_CHARS[(36 - (total % 36)) % 36]


def api(method: str, path: str, body=None, token: str | None = None):
    cmd = [
        "docker", "exec", "-i", "rasava-api",
        "curl", "-sS", "-w", "\n%{http_code}",
        "-X", method,
        f"{BASE}{path}",
    ]
    if token:
        cmd += ["-H", f"Authorization: Bearer {token}"]
    stdin_bytes = None
    if body is not None:
        cmd += ["-H", "Content-Type: application/json", "--data-binary", "@-"]
        stdin_bytes = json.dumps(body).encode("utf-8")

    proc = subprocess.run(cmd, input=stdin_bytes, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if proc.returncode != 0:
        raise RuntimeError(
            f"curl failed for {method} {path}: {proc.stderr.decode('utf-8', 'replace').strip()}"
        )
    out = proc.stdout.decode("utf-8", "replace")
    raw_body, _, status_str = out.rpartition("\n")
    status = int(status_str.strip()) if status_str.strip().isdigit() else 0
    if status < 200 or status >= 300:
        raise RuntimeError(f"API {method} {path} returned HTTP {status}: {raw_body.strip()}")
    if not raw_body.strip():
        return None
    return json.loads(raw_body)


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, default)


admin_email = env("ADMIN_EMAIL")
admin_password = env("ADMIN_PASSWORD")
business_name = env("SEED_BUSINESS_NAME", "Rasava Demo Kitchen")
owner_name = env("SEED_OWNER_NAME", "Demo Owner")
owner_email = env("SEED_OWNER_EMAIL", "owner@rasava.in")
owner_phone = env("SEED_OWNER_PHONE", "9876543210")
city = env("SEED_CITY", "Bengaluru")
state_name = env("SEED_STATE", "Karnataka")
plan_code = env("SEED_PLAN_CODE", "YEARLY")
seed_demo = env("SEED_DEMO_DATA", "1") == "1"
seed_second = env("SEED_SECOND_OUTLET", "1") == "1"
complete_owner_setup = env("SEED_COMPLETE_OWNER_SETUP", "0") == "1"
owner_permanent_pw = env("SEED_OWNER_PASSWORD", "Rasava@1234")
demo_gstin = make_valid_gstin("29AABCR1234F1Z")

print(f"[5/6] Onboarding demo restaurant '{business_name}' ({plan_code})...")
admin_login = api("POST", "/api/v1/auth/login", {"email": admin_email, "password": admin_password})
admin_token = admin_login["access_token"]

created = api(
    "POST",
    "/api/v1/admin/restaurants",
    {
        "business_name": business_name,
        "owner_name": owner_name,
        "phone": owner_phone,
        "email": owner_email,
        "city": city,
        "state_name": state_name,
        "plan_code": plan_code,
        "is_complimentary": True,
        "notes": "Dev reset seed restaurant",
    },
    token=admin_token,
)

outlet_id = created["outlet_id"]
outlet_code = created["outlet_code"]
license_status = created["license"]["status"]
creds = created["credentials"]
temp_pass = creds["temp_password"]
owner_staff_user = creds["staff_username"]
owner_staff_pass = creds["staff_password"]

summary_lines = [
    f"  Owner Email    : {owner_email}",
    f"  Owner Password : {owner_permanent_pw if complete_owner_setup else temp_pass + '  (triggers first-login Setup Wizard)'}",
    f"  POS Owner User : {owner_staff_user} / {owner_staff_pass}",
    f"  Outlet 1       : {business_name} ({outlet_code}) — {plan_code} / {license_status}",
    f"  Demo GSTIN     : {demo_gstin}",
]

if not seed_demo:
    print("[6/6] SEED_DEMO_DATA=0 — skipping tables, menu, and staff seed.")
    print("")
    print("=====================================================================")
    print("Clean database initialized & demo restaurant onboarded:")
    print("\n".join(summary_lines))
    print("=====================================================================")
    sys.exit(0)

print("[6/6] Seeding outlet setup, floorplan, menu, variations, add-ons, combos & staff...")
owner_login = api("POST", "/api/v1/auth/login", {"email": owner_email, "password": temp_pass})
owner_token = owner_login["access_token"]

if complete_owner_setup:
    api(
        "POST",
        "/api/v1/auth/complete-account-setup",
        {
            "new_password": owner_permanent_pw,
            "full_name": owner_name,
            "phone": owner_phone,
        },
        token=owner_token,
    )

# 1. Complete Outlet #1 setup
api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/complete-setup",
    {
        "outlet_type": "DINE_IN",
        "trade_name": business_name,
        "legal_name": f"{business_name} Pvt Ltd",
        "gstin": demo_gstin,
        "fssai_number": "11223344556677",
        "address_line1": "100 Feet Road, Indiranagar",
        "city": city,
        "state_name": state_name,
        "pincode": "560038",
        "phone": owner_phone,
        "day_cutoff_hour": 4,
        "gst_registration_type": "REGULAR",
        "tax_pricing_mode": "EXCLUSIVE",
        "rounding_mode": "NEAREST_WHOLE",
        "invoice_number_template": "INV/{FY}/{SEQ:5}",
        "kot_prefix": "K",
        "require_approval_for_cancel": True,
        "require_approval_for_reprint": False,
        "enabled_channels": ["DINE_IN", "TAKEAWAY", "DELIVERY"],
    },
    token=owner_token,
)

# 2. Fetch default tax groups seeded by ensure_outlet_defaults
tax_groups = api("GET", "/api/v1/tax-groups", token=owner_token)
tax_by_name = {t["name"]: t["id"] for t in tax_groups}
tax_gst5 = tax_by_name.get("GST 5%")
tax_gst18 = tax_by_name.get("GST 18%")

# 3. Seed Floorplan (3 sections, 16 tables)
sec_main = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/sections",
    {"name": "Main Hall", "service_charge_enabled": False, "service_charge_bps": 0, "display_order": 1},
    token=owner_token,
)
sec_ac = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/sections",
    {"name": "AC Dining", "service_charge_enabled": True, "service_charge_bps": 500, "display_order": 2},
    token=owner_token,
)
sec_rooftop = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/sections",
    {"name": "Rooftop Patio", "service_charge_enabled": True, "service_charge_bps": 500, "display_order": 3},
    token=owner_token,
)

api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/tables/bulk",
    {"section_id": sec_main["id"], "prefix": "T", "start_num": 1, "end_num": 8, "capacity": 4},
    token=owner_token,
)
api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/tables/bulk",
    {"section_id": sec_ac["id"], "prefix": "A", "start_num": 1, "end_num": 4, "capacity": 4},
    token=owner_token,
)
api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/tables/bulk",
    {"section_id": sec_rooftop["id"], "prefix": "R", "start_num": 1, "end_num": 4, "capacity": 6},
    token=owner_token,
)
table_count = 16

# 4. Seed Variation Templates (3)
vt_portion = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/variation-groups",
    {"name": "Portion Size", "display_order": 1, "options": ["Half", "Full"]},
    token=owner_token,
)
vt_pizza = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/variation-groups",
    {"name": "Pizza Size", "display_order": 2, "options": ['Regular (7")', 'Medium (10")', 'Large (12")']},
    token=owner_token,
)
vt_bev = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/variation-groups",
    {"name": "Beverage Size", "display_order": 3, "options": ["Regular", "Large"]},
    token=owner_token,
)

# 5. Seed Add-on Groups (4)
ag_spice = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/addon-groups",
    {
        "name": "Spice Level",
        "min_select": 1,
        "max_select": 1,
        "allow_multiple_per_option": False,
        "display_order": 1,
        "items": [
            {"name": "Mild", "dietary_type": "VEG", "price_minor": 0, "is_default": False},
            {"name": "Medium", "dietary_type": "VEG", "price_minor": 0, "is_default": True},
            {"name": "Spicy", "dietary_type": "VEG", "price_minor": 0},
            {"name": "Extra Spicy", "dietary_type": "VEG", "price_minor": 0},
        ],
    },
    token=owner_token,
)
ag_toppings = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/addon-groups",
    {
        "name": "Extra Toppings",
        "min_select": 0,
        "max_select": 3,
        "allow_multiple_per_option": True,
        "max_quantity_per_option": 3,
        "display_order": 2,
        "items": [
            {"name": "Extra Cheese", "dietary_type": "VEG", "price_minor": 4000},
            {"name": "Black Olives", "dietary_type": "VEG", "price_minor": 3000},
            {"name": "Jalapeños", "dietary_type": "VEG", "price_minor": 2500},
            {"name": "Paneer Cubes", "dietary_type": "VEG", "price_minor": 5000},
        ],
    },
    token=owner_token,
)
ag_sides = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/addon-groups",
    {
        "name": "Breads & Accompaniments",
        "min_select": 0,
        "max_select": 4,
        "allow_multiple_per_option": True,
        "max_quantity_per_option": 4,
        "display_order": 3,
        "items": [
            {"name": "Butter Naan", "dietary_type": "VEG", "price_minor": 5500},
            {"name": "Garlic Naan", "dietary_type": "VEG", "price_minor": 7000},
            {"name": "Boondi Raita", "dietary_type": "VEG", "price_minor": 4500},
            {"name": "Roasted Papad", "dietary_type": "VEG", "price_minor": 2500},
        ],
    },
    token=owner_token,
)
ag_scoops = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/addon-groups",
    {
        "name": "Ice Cream Scoop",
        "min_select": 0,
        "max_select": 2,
        "allow_multiple_per_option": False,
        "display_order": 4,
        "items": [
            {"name": "Vanilla Scoop", "dietary_type": "VEG", "price_minor": 4500},
            {"name": "Chocolate Scoop", "dietary_type": "VEG", "price_minor": 5500},
            {"name": "Pistachio Kulfi", "dietary_type": "VEG", "price_minor": 6500},
        ],
    },
    token=owner_token,
)

# 6. Seed Menu Categories (9 total, incl. 1 subcategory & 1 scheduled category)
cat_starters = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/categories",
    {"name": "Starters", "description": "Hot appetizers & crispy bites", "display_order": 1},
    token=owner_token,
)
cat_tandoor = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/categories",
    {
        "parent_id": cat_starters["id"],
        "name": "Tandoor Starters",
        "description": "Clay-oven charred kebabs & tikkas",
        "display_order": 1,
    },
    token=owner_token,
)
cat_mains = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/categories",
    {"name": "Main Course", "description": "Signature curries & dals", "display_order": 2},
    token=owner_token,
)
cat_breads = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/categories",
    {"name": "Breads & Rice", "description": "Fresh tandoori breads & aromatic biryanis", "display_order": 3},
    token=owner_token,
)
cat_pizzas = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/categories",
    {"name": "Pizzas", "description": "Wood-fired thin-crust pizzas", "display_order": 4},
    token=owner_token,
)
cat_combos = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/categories",
    {"name": "Combos & Thalis", "description": "Curated value meals for solo or family dining", "display_order": 5},
    token=owner_token,
)
cat_bev = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/categories",
    {
        "name": "Beverages",
        "description": "Freshly brewed coffee, chai & coolers",
        "availability_schedule": {"windows": [{"days": [1, 2, 3, 4, 5, 6, 7], "start": "07:00", "end": "23:30"}]},
        "display_order": 6,
    },
    token=owner_token,
)
cat_desserts = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/categories",
    {"name": "Desserts", "description": "Warm Indian sweets & sundaes", "display_order": 7},
    token=owner_token,
)
cat_packaged = api(
    "POST",
    f"/api/v1/outlets/{outlet_id}/categories",
    {"name": "Packaged Drinks", "description": "Sealed bottled beverages", "display_order": 8},
    token=owner_token,
)

# 7. Seed Menu Items (23 items exercising every Petpooja-style capability)
def create_item(payload: dict):
    return api("POST", f"/api/v1/outlets/{outlet_id}/items", payload, token=owner_token)

created_items = []

# Starters
created_items.append(create_item({
    "category_id": cat_starters["id"],
    "name": "Crispy Corn Pepper",
    "short_code": "101",
    "description": "Golden fried sweet corn tossed with cracked pepper and scallions",
    "dietary_type": "VEG",
    "tags": ["BESTSELLER", "JAIN"],
    "prep_time_minutes": 10,
    "base_price_minor": 19900,
    "packing_charge_minor": 1500,
    "tax_group_id": tax_gst5,
    "hsn_sac_code": "996331",
    "kitchen_station": "MAIN",
    "is_favorite": True,
    "display_order": 1,
}))
created_items.append(create_item({
    "category_id": cat_starters["id"],
    "name": "Egg Chilli Dry",
    "short_code": "102",
    "description": "Wok-tossed boiled eggs with bell peppers and soy garlic glaze",
    "dietary_type": "EGG",
    "tags": ["SPICY"],
    "prep_time_minutes": 12,
    "base_price_minor": 21900,
    "packing_charge_minor": 1500,
    "tax_group_id": tax_gst5,
    "kitchen_station": "MAIN",
    "addon_group_ids": [ag_spice["id"]],
    "display_order": 2,
}))

# Tandoor Starters (subcategory, variations + AC/Delivery price overrides)
paneer_tikka = create_item({
    "category_id": cat_tandoor["id"],
    "name": "Paneer Tikka",
    "short_code": "111",
    "description": "Char-grilled cottage cheese marinated in hung curd and Kashmiri chilli",
    "dietary_type": "VEG",
    "tags": ["BESTSELLER", "GLUTEN_FREE"],
    "prep_time_minutes": 15,
    "base_price_minor": 27900,
    "packing_charge_minor": 2000,
    "tax_group_id": tax_gst5,
    "kitchen_station": "TANDOOR",
    "has_variations": True,
    "is_favorite": True,
    "addon_group_ids": [ag_spice["id"]],
    "variations": [
        {"variation_template_id": vt_portion["id"], "name": "Half", "short_code": "111H", "price_minor": 18900, "is_default": False, "display_order": 1},
        {"variation_template_id": vt_portion["id"], "name": "Full", "short_code": "111F", "price_minor": 27900, "is_default": True, "display_order": 2},
    ],
    "price_overrides": [
        {"variation_index": 1, "section_id": sec_ac["id"], "price_minor": 30900},
        {"variation_index": 1, "channel_code": "DELIVERY", "price_minor": 29900},
    ],
    "display_order": 1,
})
created_items.append(paneer_tikka)

created_items.append(create_item({
    "category_id": cat_tandoor["id"],
    "name": "Chicken Malai Tikka",
    "short_code": "112",
    "description": "Tender chicken morsels coated in cream, cashew paste and cardamom",
    "dietary_type": "NON_VEG",
    "tags": ["MILD", "CHEF_SPECIAL"],
    "prep_time_minutes": 18,
    "base_price_minor": 32900,
    "packing_charge_minor": 2000,
    "tax_group_id": tax_gst5,
    "kitchen_station": "TANDOOR",
    "has_variations": True,
    "variations": [
        {"variation_template_id": vt_portion["id"], "name": "Half", "price_minor": 21900, "display_order": 1},
        {"variation_template_id": vt_portion["id"], "name": "Full", "price_minor": 32900, "is_default": True, "display_order": 2},
    ],
    "display_order": 2,
}))

# Main Course
dal_makhani = create_item({
    "category_id": cat_mains["id"],
    "name": "Dal Makhani",
    "short_code": "201",
    "description": "24-hour slow-simmered black lentils finished with white butter and cream",
    "dietary_type": "VEG",
    "tags": ["BESTSELLER", "MILD", "DAIRY"],
    "prep_time_minutes": 12,
    "base_price_minor": 24900,
    "packing_charge_minor": 2000,
    "tax_group_id": tax_gst5,
    "kitchen_station": "MAIN",
    "has_variations": True,
    "is_favorite": True,
    "addon_group_ids": [ag_sides["id"]],
    "variations": [
        {"variation_template_id": vt_portion["id"], "name": "Half", "price_minor": 16900, "display_order": 1},
        {"variation_template_id": vt_portion["id"], "name": "Full", "price_minor": 24900, "is_default": True, "display_order": 2},
    ],
    "display_order": 1,
})
created_items.append(dal_makhani)

butter_chicken = create_item({
    "category_id": cat_mains["id"],
    "name": "Butter Chicken",
    "short_code": "202",
    "description": "Tandoor-roasted chicken simmered in velvety tomato-butter gravy",
    "dietary_type": "NON_VEG",
    "tags": ["BESTSELLER", "CHEF_SPECIAL", "DAIRY"],
    "prep_time_minutes": 16,
    "base_price_minor": 34900,
    "packing_charge_minor": 2500,
    "tax_group_id": tax_gst5,
    "kitchen_station": "MAIN",
    "has_variations": True,
    "is_favorite": True,
    "addon_group_ids": [ag_spice["id"], ag_sides["id"]],
    "variations": [
        {"variation_template_id": vt_portion["id"], "name": "Half", "price_minor": 22900, "display_order": 1},
        {"variation_template_id": vt_portion["id"], "name": "Full", "price_minor": 34900, "is_default": True, "display_order": 2},
    ],
    "price_overrides": [
        {"variation_index": 1, "section_id": sec_rooftop["id"], "price_minor": 37900},
        {"variation_index": 1, "channel_code": "DELIVERY", "price_minor": 36900},
    ],
    "display_order": 2,
}))
created_items.append(butter_chicken)

created_items.append(create_item({
    "category_id": cat_mains["id"],
    "name": "Kadhai Paneer",
    "short_code": "203",
    "description": "Paneer cubes and bell peppers tossed in freshly pounded coriander-chilli masala",
    "dietary_type": "VEG",
    "tags": ["SPICY"],
    "prep_time_minutes": 14,
    "base_price_minor": 26900,
    "packing_charge_minor": 2000,
    "tax_group_id": tax_gst5,
    "kitchen_station": "MAIN",
    "addon_group_ids": [ag_spice["id"], ag_sides["id"]],
    "display_order": 3,
}))

created_items.append(create_item({
    "category_id": cat_mains["id"],
    "name": "Chef's Special Catch",
    "short_code": "299",
    "description": "Market-priced seasonal seafood or regional special",
    "dietary_type": "NON_VEG",
    "tags": ["CHEF_SPECIAL"],
    "base_price_minor": 0,
    "tax_group_id": tax_gst5,
    "kitchen_station": "MAIN",
    "order_types": ["DINE_IN"],
    "is_open_price": True,
    "is_discountable": False,
    "display_order": 4,
}))

# Breads & Rice
butter_naan = create_item({
    "category_id": cat_breads["id"],
    "name": "Butter Naan",
    "short_code": "301",
    "description": "Soft leavened clay-oven flatbread brushed with melted butter",
    "dietary_type": "VEG",
    "tags": ["DAIRY"],
    "prep_time_minutes": 5,
    "base_price_minor": 5500,
    "packing_charge_minor": 500,
    "tax_group_id": tax_gst5,
    "kitchen_station": "TANDOOR",
    "is_favorite": True,
    "display_order": 1,
})
created_items.append(butter_naan)

created_items.append(create_item({
    "category_id": cat_breads["id"],
    "name": "Garlic Naan",
    "short_code": "302",
    "description": "Tandoori naan topped with roasted garlic and fresh coriander",
    "dietary_type": "VEG",
    "tags": ["BESTSELLER"],
    "prep_time_minutes": 6,
    "base_price_minor": 7000,
    "packing_charge_minor": 500,
    "tax_group_id": tax_gst5,
    "kitchen_station": "TANDOOR",
    "display_order": 2,
}))

created_items.append(create_item({
    "category_id": cat_breads["id"],
    "name": "Hyderabadi Dum Biryani",
    "short_code": "303",
    "description": "Long-grain basmati rice layered with saffron, herbs and spiced masala",
    "dietary_type": "NON_VEG",
    "tags": ["BESTSELLER", "SPICY"],
    "prep_time_minutes": 18,
    "base_price_minor": 31900,
    "packing_charge_minor": 2500,
    "tax_group_id": tax_gst5,
    "kitchen_station": "MAIN",
    "has_variations": True,
    "addon_group_ids": [ag_spice["id"]],
    "variations": [
        {"variation_template_id": vt_portion["id"], "name": "Half", "price_minor": 21900, "display_order": 1},
        {"variation_template_id": vt_portion["id"], "name": "Full", "price_minor": 31900, "is_default": True, "display_order": 2},
    ],
    "display_order": 3,
}))

jeera_rice = create_item({
    "category_id": cat_breads["id"],
    "name": "Jeera Rice",
    "short_code": "304",
    "description": "Steamed basmati rice tempered with cumin seeds and ghee",
    "dietary_type": "VEG",
    "tags": ["MILD", "GLUTEN_FREE"],
    "prep_time_minutes": 8,
    "base_price_minor": 14900,
    "packing_charge_minor": 1500,
    "tax_group_id": tax_gst5,
    "kitchen_station": "MAIN",
    "display_order": 4,
})
created_items.append(jeera_rice)

# Pizzas (with variation-level add-on group links!)
created_items.append(create_item({
    "category_id": cat_pizzas["id"],
    "name": "Farmhouse Pizza",
    "short_code": "401",
    "description": "Crisp wood-fired base loaded with peppers, onions, mushrooms and mozzarella",
    "dietary_type": "VEG",
    "tags": ["BESTSELLER", "DAIRY"],
    "prep_time_minutes": 15,
    "base_price_minor": 34900,
    "packing_charge_minor": 3000,
    "packing_charge_mode": "FLAT",
    "tax_group_id": tax_gst5,
    "kitchen_station": "MAIN",
    "has_variations": True,
    "variations": [
        {
            "variation_template_id": vt_pizza["id"],
            "name": 'Regular (7")',
            "price_minor": 24900,
            "addon_group_ids": [ag_toppings["id"]],
            "display_order": 1,
        },
        {
            "variation_template_id": vt_pizza["id"],
            "name": 'Medium (10")',
            "price_minor": 34900,
            "is_default": True,
            "addon_group_ids": [ag_toppings["id"]],
            "display_order": 2,
        },
        {
            "variation_template_id": vt_pizza["id"],
            "name": 'Large (12")',
            "price_minor": 47900,
            "addon_group_ids": [ag_toppings["id"]],
            "display_order": 3,
        },
    ],
    "display_order": 1,
}))

# Beverages
masala_chai = create_item({
    "category_id": cat_bev["id"],
    "name": "Masala Chai",
    "short_code": "501",
    "description": "Fresh Assam tea brewed with ginger, cardamom and crushed spices",
    "dietary_type": "VEG",
    "tags": ["BESTSELLER"],
    "prep_time_minutes": 5,
    "base_price_minor": 6000,
    "packing_charge_minor": 1000,
    "tax_group_id": tax_gst5,
    "kitchen_station": "BAR",
    "is_favorite": True,
    "display_order": 1,
})
created_items.append(masala_chai)

cold_coffee = create_item({
    "category_id": cat_bev["id"],
    "name": "Classic Cold Coffee",
    "short_code": "502",
    "description": "Chilled espresso blended with milk and vanilla ice cream",
    "dietary_type": "VEG",
    "tags": ["DAIRY"],
    "prep_time_minutes": 5,
    "base_price_minor": 12900,
    "packing_charge_minor": 1500,
    "tax_group_id": tax_gst5,
    "kitchen_station": "BAR",
    "has_variations": True,
    "variations": [
        {"variation_template_id": vt_bev["id"], "name": "Regular", "price_minor": 12900, "is_default": True, "display_order": 1},
        {"variation_template_id": vt_bev["id"], "name": "Large", "price_minor": 16900, "display_order": 2},
    ],
    "display_order": 2,
})
created_items.append(cold_coffee)

created_items.append(create_item({
    "category_id": cat_bev["id"],
    "name": "Fresh Lime Soda",
    "short_code": "503",
    "description": "Sparkling citrus refresher (sweet, salted, or mixed)",
    "dietary_type": "VEG",
    "tags": ["VEGAN", "GLUTEN_FREE"],
    "prep_time_minutes": 3,
    "base_price_minor": 8900,
    "tax_group_id": tax_gst5,
    "kitchen_station": "BAR",
    "display_order": 3,
}))

created_items.append(create_item({
    "category_id": cat_bev["id"],
    "name": "Seasonal Mango Lassi",
    "short_code": "504",
    "description": "Thick Alphonso mango yogurt smoothie",
    "dietary_type": "VEG",
    "tags": ["NEW", "DAIRY"],
    "prep_time_minutes": 4,
    "base_price_minor": 13900,
    "tax_group_id": tax_gst5,
    "kitchen_station": "BAR",
    "is_available": False,
    "display_order": 4,
}))

# Desserts (incl. weight/decimal item & add-on scoops)
created_items.append(create_item({
    "category_id": cat_desserts["id"],
    "name": "Warm Gulab Jamun (2 pcs)",
    "short_code": "601",
    "description": "Milk-solid dumplings steeped in rose-cardamom syrup",
    "dietary_type": "VEG",
    "tags": ["BESTSELLER", "DAIRY"],
    "prep_time_minutes": 4,
    "base_price_minor": 9900,
    "packing_charge_minor": 1000,
    "tax_group_id": tax_gst5,
    "kitchen_station": "DESSERT",
    "addon_group_ids": [ag_scoops["id"]],
    "display_order": 1,
}))

created_items.append(create_item({
    "category_id": cat_desserts["id"],
    "name": "Gulab Jamun by Weight",
    "short_code": "602",
    "description": "Fresh box packed by weight for takeaway & gifting",
    "dietary_type": "VEG",
    "tags": ["DAIRY"],
    "allow_decimals": True,
    "unit_label": "kg",
    "base_price_minor": 48000,
    "packing_charge_minor": 2000,
    "packing_charge_mode": "FLAT",
    "tax_group_id": tax_gst5,
    "kitchen_station": "DESSERT",
    "order_types": ["TAKEAWAY", "DELIVERY"],
    "display_order": 2,
}))

# Packaged Drinks (GST 18%)
created_items.append(create_item({
    "category_id": cat_packaged["id"],
    "name": "Mineral Water 1L",
    "short_code": "701",
    "description": "Chilled sealed packaged drinking water",
    "item_kind": "PACKAGED",
    "dietary_type": "VEG",
    "tags": ["VEGAN"],
    "base_price_minor": 3000,
    "tax_group_id": tax_gst18,
    "is_tax_inclusive": True,
    "hsn_sac_code": "22011010",
    "kitchen_station": "BAR",
    "is_discountable": False,
    "display_order": 1,
}))

created_items.append(create_item({
    "category_id": cat_packaged["id"],
    "name": "Masala Cold Drink (300 ml)",
    "short_code": "702",
    "description": "Chilled sparkling bottle",
    "item_kind": "PACKAGED",
    "dietary_type": "VEG",
    "tags": ["VEGAN"],
    "base_price_minor": 6000,
    "tax_group_id": tax_gst18,
    "is_tax_inclusive": True,
    "kitchen_station": "BAR",
    "display_order": 2,
}))

# Combos (lookup variation IDs from outlet menu response)
menu_bundle = api("GET", f"/api/v1/outlets/{outlet_id}/menu", token=owner_token)
vars_by_item = {}
for v in menu_bundle.get("menu_item_variations", []):
    vars_by_item.setdefault(v["menu_item_id"], []).append(v)

dal_half_var = next((v["id"] for v in vars_by_item.get(dal_makhani["id"], []) if v["name"] == "Half"), None)
bc_half_var = next((v["id"] for v in vars_by_item.get(butter_chicken["id"], []) if v["name"] == "Half"), None)
bc_full_var = next((v["id"] for v in vars_by_item.get(butter_chicken["id"], []) if v["name"] == "Full"), None)
pt_full_var = next((v["id"] for v in vars_by_item.get(paneer_tikka["id"], []) if v["name"] == "Full"), None)

created_items.append(create_item({
    "category_id": cat_combos["id"],
    "name": "Executive Veg Thali Combo",
    "short_code": "801",
    "description": "Complete solo meal: main, bread/rice & beverage",
    "item_type": "COMBO",
    "dietary_type": "VEG",
    "tags": ["BESTSELLER"],
    "prep_time_minutes": 15,
    "base_price_minor": 29900,
    "packing_charge_minor": 2500,
    "packing_charge_mode": "FLAT",
    "tax_group_id": tax_gst5,
    "kitchen_station": "MAIN",
    "is_favorite": True,
    "menu_item_combo_groups": [
        {
            "name": "Choose Main",
            "min_select": 1,
            "max_select": 1,
            "display_order": 1,
            "items": [
                {"menu_item_id": dal_makhani["id"], "menu_item_variation_id": dal_half_var, "price_delta_minor": 0, "is_default": True, "display_order": 1},
            ],
        },
        {
            "name": "Choose Bread or Rice",
            "min_select": 1,
            "max_select": 1,
            "display_order": 2,
            "items": [
                {"menu_item_id": butter_naan["id"], "price_delta_minor": 0, "is_default": True, "display_order": 1},
                {"menu_item_id": jeera_rice["id"], "price_delta_minor": 3000, "is_default": False, "display_order": 2},
            ],
        },
        {
            "name": "Choose Beverage",
            "min_select": 1,
            "max_select": 1,
            "display_order": 3,
            "items": [
                {"menu_item_id": masala_chai["id"], "price_delta_minor": 0, "is_default": True, "display_order": 1},
                {"menu_item_id": cold_coffee["id"], "price_delta_minor": 4000, "is_default": False, "display_order": 2},
            ],
        },
    ],
    "display_order": 1,
}))

created_items.append(create_item({
    "category_id": cat_combos["id"],
    "name": "Weekend Family Feast",
    "short_code": "802",
    "description": "Serves 4: tandoor starter, signature curry & breads",
    "item_type": "COMBO",
    "dietary_type": "NON_VEG",
    "tags": ["CHEF_SPECIAL"],
    "prep_time_minutes": 25,
    "base_price_minor": 89900,
    "packing_charge_minor": 4000,
    "packing_charge_mode": "FLAT",
    "tax_group_id": tax_gst5,
    "kitchen_station": "MAIN",
    "menu_item_combo_groups": [
        {
            "name": "Starter",
            "min_select": 1,
            "max_select": 1,
            "display_order": 1,
            "items": [
                {"menu_item_id": paneer_tikka["id"], "menu_item_variation_id": pt_full_var, "price_delta_minor": 0, "is_default": True, "display_order": 1},
            ],
        },
        {
            "name": "Main Curry",
            "min_select": 1,
            "max_select": 1,
            "display_order": 2,
            "items": [
                {"menu_item_id": butter_chicken["id"], "menu_item_variation_id": bc_full_var, "price_delta_minor": 0, "is_default": True, "display_order": 1},
                {"menu_item_id": butter_chicken["id"], "menu_item_variation_id": bc_half_var, "price_delta_minor": 0, "is_default": False, "display_order": 2},
            ],
        },
    ],
    "display_order": 2,
}))

# 8. Optional 2nd Demo Outlet (tests multi-outlet switcher, HO views & independent cloned menu)
outlet2_id = None
outlet2_summary = None
if seed_second:
    cafe_name = f"{business_name} - Cafe"
    outlet2 = api(
        "POST",
        "/api/v1/outlets",
        {
            "trade_name": cafe_name,
            "legal_name": f"{business_name} Pvt Ltd",
            "outlet_type": "CAFE",
            "clone_from_outlet_id": outlet_id,
            "clone_options": {
                "copy_settings": True,
                "copy_channels_and_payments": True,
                "copy_kitchen_stations": True,
                "copy_menu": True,
                "copy_floorplan": False,
            },
            "address_line1": "12th Main, HAL 2nd Stage",
            "city": city,
            "state_name": state_name,
            "pincode": "560038",
            "phone": owner_phone,
        },
        token=owner_token,
    )
    outlet2_id = outlet2["id"]
    api(
        "POST",
        f"/api/v1/admin/outlets/{outlet2_id}/license/activate",
        {
            "plan_code": plan_code,
            "is_complimentary": True,
            "notes": "Dev reset seed second outlet",
        },
        token=admin_token,
    )
    api(
        "POST",
        f"/api/v1/outlets/{outlet2_id}/complete-setup",
        {
            "outlet_type": "CAFE",
            "trade_name": cafe_name,
            "legal_name": f"{business_name} Pvt Ltd",
            "address_line1": "12th Main, HAL 2nd Stage",
            "city": city,
            "state_name": state_name,
            "pincode": "560038",
            "phone": owner_phone,
            "enabled_channels": ["DINE_IN", "TAKEAWAY"],
        },
        token=owner_token,
    )
    sec_cafe = api(
        "POST",
        f"/api/v1/outlets/{outlet2_id}/sections",
        {"name": "Café Seating", "service_charge_enabled": False, "service_charge_bps": 0, "display_order": 1},
        token=owner_token,
    )
    api(
        "POST",
        f"/api/v1/outlets/{outlet2_id}/tables/bulk",
        {"section_id": sec_cafe["id"], "prefix": "C", "start_num": 1, "end_num": 6, "capacity": 2},
        token=owner_token,
    )
    outlet2_summary = f"{cafe_name} ({outlet2['outlet_code']}) — 6 tables, independent cloned menu"

# 9. Seed POS Staff Accounts across roles
roles = api("GET", "/api/v1/roles", token=owner_token)
role_by_name = {r["name"]: r["id"] for r in roles}
both_outlets = [outlet_id] + ([outlet2_id] if outlet2_id else [])
staff_specs = [
    ("manager1", "Priya Nair", "9876543211", "Manager", "manager123", both_outlets),
    ("biller1", "Arjun Rao", "9876543212", "Biller", "biller123", [outlet_id]),
    ("captain1", "Kiran Shetty", "9876543213", "Captain", "captain123", [outlet_id]),
    ("chef1", "Meera Menon", "9876543214", "Chef", "chef123", [outlet_id]),
]
for uname, fname, phone, rname, pw, oids in staff_specs:
    rid = role_by_name.get(rname)
    if not rid:
        continue
    api(
        "POST",
        "/api/v1/staff",
        {
            "username": uname,
            "full_name": fname,
            "phone": phone,
            "role_id": rid,
            "password": pw,
            "outlet_ids": oids,
        },
        token=owner_token,
    )

# Clean up temporary owner seed session
api("POST", "/api/v1/auth/logout-all", token=owner_token)

summary_lines.append(f"  Floorplan 1    : 3 sections, {table_count} tables (T1–T8, A1–A4, R1–R4)")
summary_lines.append(f"  Menu Seeded    : 9 categories (incl. subcategory + schedule), {len(created_items)} items")
summary_lines.append("  Menu Features  : 3 variation templates, 4 add-on groups, 2 combos, price overrides")
summary_lines.append("  POS Staff      : manager1/manager123, biller1/biller123, captain1/captain123, chef1/chef123")
if outlet2_summary:
    summary_lines.append(f"  Outlet 2       : {outlet2_summary}")

print("")
print("=====================================================================")
print("Clean database initialized & full demo environment seeded:")
print("\n".join(summary_lines))
print("=====================================================================")
PYEOF

docker compose ps
