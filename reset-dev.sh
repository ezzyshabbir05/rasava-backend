#!/usr/bin/env bash
set -euo pipefail

# =====================================================================
# Rasava POS Backend — Dev Full Reset & Client-Demo Seed Script
#
# Wipes the PostgreSQL 19 volume, rebuilds `rasava-api`, runs clean
# migrations, and ALWAYS seeds a realistic, client-ready multi-outlet
# restaurant environment:
#   • Owner account ready to sign in (owner@rasava.in / Rasava@1234)
#   • Outlet 1: Rasava Demo Kitchen (Indiranagar) — 3 areas, 16 tables
#   • Outlet 2: Rasava Demo Kitchen - Cafe (Koramangala) — 6 tables
#   • Complete Petpooja 1-level menu (9 flat categories, 23 items,
#     inline variations, inline dish & per-variation add-ons, combos,
#     price overrides, scheduled & paused items)
#   • Active POS staff (manager1, biller1, captain1, chef1)
#   • Active Master Stations with connection event history
#   • 35 days of realistic orders, KOTs, GST invoices (B2C + B2B),
#     payments (UPI/Card/Cash/Credit + refunds), voids, discounts,
#     customers & Khata ledger, reservations, waitlist, cash shifts
#     (14 closed + 1 open per outlet), day-end Z-reports & audit logs
#
# Usage:
#   ./reset-dev.sh                  # asks to type RESET, rebuilds + seeds demo
#   ./reset-dev.sh --yes            # non-interactive full reset + demo seed
#   ./reset-dev.sh --yes --db-only  # wipe DB + migrate only (no demo data)
#   ./reset-dev.sh --yes --no-build # skip Docker image rebuild (faster)
# =====================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

ASSUME_YES=0
DB_ONLY=0
NO_BUILD=0

for arg in "$@"; do
  case "$arg" in
    --yes|-y) ASSUME_YES=1 ;;
    --db-only) DB_ONLY=1 ;;
    --no-build) NO_BUILD=1 ;;
    --help|-h)
      sed -n '4,30p' "$0"
      exit 0
      ;;
    *)
      echo "ERROR: Unknown option '$arg'. Run ./reset-dev.sh --help for usage." >&2
      exit 1
      ;;
  esac
done

if [[ ! -f ".env" ]]; then
  echo "ERROR: ${SCRIPT_DIR}/.env not found. Aborting." >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker is required on the host." >&2
  exit 1
fi

if [[ "$ASSUME_YES" -ne 1 ]]; then
  echo "WARNING: This will PERMANENTLY DELETE all data in PostgreSQL volume 'pg19_data'"
  if [[ "$DB_ONLY" -eq 1 ]]; then
    echo "         and restart rasava-pg19 + rasava-api with an empty migrated database."
  else
    echo "         and restart rasava-pg19 + rasava-api with fresh demo data."
  fi
  read -r -p "Type 'RESET' to continue: " CONFIRM
  if [[ "$CONFIRM" != "RESET" ]]; then
    echo "Aborted."
    exit 1
  fi
fi

START_TS="$(date +%s)"

read_env_var() {
  local key="$1"
  local default_val="${2:-}"
  local line
  line="$(grep -E "^${key}=" .env | tail -n 1 || true)"
  if [[ -n "$line" ]]; then
    local val="${line#*=}"
    val="${val%$'\r'}"
    if [[ "$val" =~ ^\"(.*)\"$ || "$val" =~ ^\'(.*)\'$ ]]; then
      val="${BASH_REMATCH[1]}"
    fi
    printf '%s' "$val"
  else
    printf '%s' "$default_val"
  fi
}

PROXY_NET="$(read_env_var SHARED_PROXY_NETWORK edge_net)"
if ! docker network inspect "$PROXY_NET" >/dev/null 2>&1; then
  echo "ERROR: External Docker network '${PROXY_NET}' not found." >&2
  echo "       Create it first (docker network create ${PROXY_NET}) or check SHARED_PROXY_NETWORK in .env." >&2
  exit 1
fi

echo "[1/6] Stopping stack and deleting PostgreSQL volume..."
docker compose down -v --remove-orphans

if [[ "$NO_BUILD" -eq 1 ]]; then
  echo "[2/6] Starting rasava-pg19 + rasava-api (no rebuild)..."
  docker compose up -d
else
  echo "[2/6] Rebuilding and starting rasava-pg19 + rasava-api..."
  docker compose up -d --build
fi

echo "[3/6] Waiting for rasava-api healthcheck..."
for i in $(seq 1 40); do
  STATUS="$(docker inspect --format '{{.State.Health.Status}}' rasava-api 2>/dev/null || echo 'starting')"
  if [[ "$STATUS" == "healthy" ]]; then
    echo "      rasava-api is healthy."
    break
  fi
  if [[ "$i" -eq 40 ]]; then
    echo "ERROR: rasava-api did not become healthy in time (last status: ${STATUS})." >&2
    docker logs --tail 60 rasava-api >&2 || true
    exit 1
  fi
  sleep 2
done

echo "[4/6] Verifying API readiness..."
docker exec rasava-api curl -fsS http://127.0.0.1:8080/readyz
echo ""

if [[ "$DB_ONLY" -eq 1 ]]; then
  ELAPSED=$(( $(date +%s) - START_TS ))
  echo ""
  echo "====================================================================="
  echo "Database wiped & migrated cleanly in ${ELAPSED}s (no demo data seeded)."
  echo "====================================================================="
  docker compose ps
  exit 0
fi

PG_DB="$(read_env_var POSTGRES_DB rasava_pos)"
PG_USER="$(read_env_var POSTGRES_USER rasava)"

if ! command -v python3 >/dev/null 2>&1; then
  echo "ERROR: python3 is required on the host to run demo seeding." >&2
  exit 1
fi

export PG_DB PG_USER

python3 - <<'PYEOF'
import datetime
import json
import os
import random
import subprocess
import uuid

BASE = "http://127.0.0.1:8080"
IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"

BUSINESS_NAME = "Rasava Demo Kitchen"
CAFE_NAME = "Rasava Demo Kitchen - Cafe"
OWNER_NAME = "Aarav Mehta"
OWNER_EMAIL = "owner@rasava.in"
OWNER_PASSWORD = "Rasava@1234"
OWNER_PHONE = "9876543210"
CITY = "Bengaluru"
STATE = "Karnataka"
PLAN_CODE = "YEARLY"
DAYS_HISTORY = 35

rng = random.Random(20261228)


def make_valid_gstin(prefix14: str) -> str:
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
    return json.loads(raw_body) if raw_body.strip() else None


def sql_str(val) -> str:
    if val is None:
        return "NULL"
    return "'" + str(val).replace("'", "''") + "'"


def sql_json(val) -> str:
    return sql_str(json.dumps(val, ensure_ascii=False)) + "::jsonb"


def sql_ts(dt: datetime.datetime) -> str:
    return sql_str(dt.astimezone(datetime.timezone.utc).isoformat()) + "::timestamptz"


def round_nearest_whole(paise: int) -> tuple[int, int]:
    rounded = ((paise + 50) // 100) * 100
    return rounded, rounded - paise


def run_psql(sql_text: str):
    pg_user = os.environ["PG_USER"]
    pg_db = os.environ["PG_DB"]
    proc = subprocess.run(
        ["docker", "exec", "-i", "rasava-pg19", "psql", "-v", "ON_ERROR_STOP=1", "-U", pg_user, "-d", pg_db, "-q"],
        input=sql_text.encode("utf-8"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"psql seed failed:\n{proc.stderr.decode('utf-8', 'replace')}")


def hash_password_via_api(plain: str) -> str:
    proc = subprocess.run(
        ["docker", "exec", "rasava-api", "/usr/local/bin/rasava-api", "hash-password", plain],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"hash-password failed: {proc.stderr.decode('utf-8', 'replace').strip()}"
        )
    return proc.stdout.decode("utf-8", "replace").strip()


demo_gstin = make_valid_gstin("29AABCR1234F1Z")

print(f"[5/6] Creating '{BUSINESS_NAME}' (+ Cafe outlet), floorplans, menu & staff...")
tenant_id = str(uuid.uuid4())
owner_id = str(uuid.uuid4())
outlet1_id = str(uuid.uuid4())
outlet1_code = f"OUT-{outlet1_id.replace('-', '')[-6:].upper()}"
license1_id = str(uuid.uuid4())
station1_id = str(uuid.uuid4())
owner_pw_hash = hash_password_via_api(OWNER_PASSWORD)
now_utc = datetime.datetime.now(datetime.timezone.utc)
valid_until_utc = now_utc + datetime.timedelta(days=365)
grace_until_utc = valid_until_utc + datetime.timedelta(days=7)

run_psql(f"""
BEGIN;
INSERT INTO tenants (id, code, legal_name, display_name, primary_email, primary_phone, is_active)
VALUES ({sql_str(tenant_id)}, 'DEMO-RASAVA', {sql_str(f"{BUSINESS_NAME} Pvt Ltd")}, {sql_str(BUSINESS_NAME)}, {sql_str(OWNER_EMAIL)}, {sql_str(OWNER_PHONE)}, TRUE);

INSERT INTO users (id, tenant_id, email, phone, full_name, password_hash, role, must_change_password, setup_completed_at, is_active)
VALUES ({sql_str(owner_id)}, {sql_str(tenant_id)}, {sql_str(OWNER_EMAIL)}, {sql_str(OWNER_PHONE)}, {sql_str(OWNER_NAME)}, {sql_str(owner_pw_hash)}, 'TENANT_OWNER', FALSE, {sql_ts(now_utc)}, TRUE);

INSERT INTO outlets (id, tenant_id, outlet_code, trade_name, legal_name, outlet_type, gstin, gst_state_code, fssai_number, address_line1, city, state_name, pincode, phone, day_cutoff_hour, is_active)
VALUES ({sql_str(outlet1_id)}, {sql_str(tenant_id)}, {sql_str(outlet1_code)}, {sql_str(BUSINESS_NAME)}, {sql_str(f"{BUSINESS_NAME} Pvt Ltd")}, 'DINE_IN', {sql_str(demo_gstin)}, '29', '11223344556677', '100 Feet Road, Indiranagar', {sql_str(CITY)}, {sql_str(STATE)}, '560038', {sql_str(OWNER_PHONE)}, 4, TRUE);

INSERT INTO outlet_licenses (id, tenant_id, outlet_id, plan_id, status, starts_at, valid_until, grace_until, license_version, updated_by_user_id)
SELECT {sql_str(license1_id)}, {sql_str(tenant_id)}, {sql_str(outlet1_id)}, id, 'ACTIVE', {sql_ts(now_utc)}, {sql_ts(valid_until_utc)}, {sql_ts(grace_until_utc)}, 1, {sql_str(owner_id)}
FROM license_plans WHERE code = {sql_str(PLAN_CODE)} LIMIT 1;

INSERT INTO license_transactions (id, tenant_id, outlet_id, outlet_license_id, plan_id, action, duration_days, base_amount_minor, discount_minor, gst_amount_minor, total_amount_minor, is_complimentary, payment_mode, receipt_number, new_valid_until, notes, performed_by_user_id)
SELECT {sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet1_id)}, {sql_str(license1_id)}, id, 'ACTIVATE', 365, 0, 0, 0, 0, TRUE, 'DEMO_SEED', 'DEMO-0001', {sql_ts(valid_until_utc)}, 'Demo client showcase restaurant', {sql_str(owner_id)}
FROM license_plans WHERE code = {sql_str(PLAN_CODE)} LIMIT 1;

INSERT INTO outlet_master_stations (id, tenant_id, outlet_id, station_code, status)
VALUES ({sql_str(station1_id)}, {sql_str(tenant_id)}, {sql_str(outlet1_id)}, {sql_str(f"MS-{outlet1_code}")}, 'UNPAIRED');
COMMIT;
""")

owner_token = api("POST", "/api/v1/auth/login", {"email": OWNER_EMAIL, "password": OWNER_PASSWORD})["access_token"]

# Complete Outlet #1 setup
api(
    "POST",
    f"/api/v1/outlets/{outlet1_id}/complete-setup",
    {
        "outlet_type": "DINE_IN",
        "trade_name": BUSINESS_NAME,
        "legal_name": f"{BUSINESS_NAME} Pvt Ltd",
        "gstin": demo_gstin,
        "fssai_number": "11223344556677",
        "address_line1": "100 Feet Road, Indiranagar",
        "city": CITY,
        "state_name": STATE,
        "pincode": "560038",
        "phone": OWNER_PHONE,
        "day_cutoff_hour": 4,
        "gst_registration_type": "REGULAR",
        "tax_pricing_mode": "EXCLUSIVE",
        "rounding_mode": "NEAREST_WHOLE",
        "invoice_number_template": "INV/{FY}/{SEQ:5}",
        "kot_prefix": "K",
        "enabled_channels": ["DINE_IN", "TAKEAWAY", "DELIVERY"],
    },
    token=owner_token,
)

# Outlet #1 Floorplan (3 sections, 16 tables)
sec_main = api("POST", f"/api/v1/outlets/{outlet1_id}/sections", {"name": "Main Hall", "service_charge_enabled": False, "service_charge_bps": 0, "display_order": 1}, token=owner_token)
sec_ac = api("POST", f"/api/v1/outlets/{outlet1_id}/sections", {"name": "AC Dining", "service_charge_enabled": True, "service_charge_bps": 500, "display_order": 2}, token=owner_token)
sec_rooftop = api("POST", f"/api/v1/outlets/{outlet1_id}/sections", {"name": "Rooftop Patio", "service_charge_enabled": True, "service_charge_bps": 500, "display_order": 3}, token=owner_token)

api("POST", f"/api/v1/outlets/{outlet1_id}/tables/bulk", {"section_id": sec_main["id"], "prefix": "T", "start_num": 1, "end_num": 8, "capacity": 4}, token=owner_token)
api("POST", f"/api/v1/outlets/{outlet1_id}/tables/bulk", {"section_id": sec_ac["id"], "prefix": "A", "start_num": 1, "end_num": 4, "capacity": 4}, token=owner_token)
api("POST", f"/api/v1/outlets/{outlet1_id}/tables/bulk", {"section_id": sec_rooftop["id"], "prefix": "R", "start_num": 1, "end_num": 4, "capacity": 6}, token=owner_token)

# Inline add-on group definitions (strictly dish/variation-owned — no shared library)
SPICE_GROUP = {
    "name": "Spice Level", "min_select": 1, "max_select": 1, "display_order": 1,
    "items": [
        {"name": "Mild", "dietary_type": "VEG", "price_minor": 0},
        {"name": "Medium", "dietary_type": "VEG", "price_minor": 0, "is_default": True},
        {"name": "Spicy", "dietary_type": "VEG", "price_minor": 0},
        {"name": "Extra Spicy", "dietary_type": "VEG", "price_minor": 0},
    ],
}
TOPPINGS_GROUP = {
    "name": "Extra Toppings", "min_select": 0, "max_select": 3, "allow_multiple_per_option": True, "max_quantity_per_option": 3, "display_order": 1,
    "items": [
        {"name": "Extra Cheese", "dietary_type": "VEG", "price_minor": 4000},
        {"name": "Black Olives", "dietary_type": "VEG", "price_minor": 3000},
        {"name": "Jalapeños", "dietary_type": "VEG", "price_minor": 2500},
        {"name": "Paneer Cubes", "dietary_type": "VEG", "price_minor": 5000},
    ],
}
SIDES_GROUP = {
    "name": "Breads & Accompaniments", "min_select": 0, "max_select": 4, "allow_multiple_per_option": True, "max_quantity_per_option": 4, "display_order": 2,
    "items": [
        {"name": "Butter Naan", "dietary_type": "VEG", "price_minor": 5500},
        {"name": "Garlic Naan", "dietary_type": "VEG", "price_minor": 7000},
        {"name": "Boondi Raita", "dietary_type": "VEG", "price_minor": 4500},
        {"name": "Roasted Papad", "dietary_type": "VEG", "price_minor": 2500},
    ],
}
SCOOPS_GROUP = {
    "name": "Ice Cream Scoop", "min_select": 0, "max_select": 2, "display_order": 1,
    "items": [
        {"name": "Vanilla Scoop", "dietary_type": "VEG", "price_minor": 4500},
        {"name": "Chocolate Scoop", "dietary_type": "VEG", "price_minor": 5500},
        {"name": "Pistachio Kulfi", "dietary_type": "VEG", "price_minor": 6500},
    ],
}

# Flat 1-level categories (9 total, incl. scheduled category)
cat_starters = api("POST", f"/api/v1/outlets/{outlet1_id}/categories", {"name": "Starters", "description": "Hot appetizers & crispy bites", "display_order": 1}, token=owner_token)
cat_tandoor = api("POST", f"/api/v1/outlets/{outlet1_id}/categories", {"name": "Tandoor Starters", "description": "Clay-oven kebabs & tikkas", "display_order": 2}, token=owner_token)
cat_mains = api("POST", f"/api/v1/outlets/{outlet1_id}/categories", {"name": "Main Course", "description": "Signature curries & dals", "display_order": 3}, token=owner_token)
cat_breads = api("POST", f"/api/v1/outlets/{outlet1_id}/categories", {"name": "Breads & Rice", "description": "Tandoori breads & biryanis", "display_order": 4}, token=owner_token)
cat_pizzas = api("POST", f"/api/v1/outlets/{outlet1_id}/categories", {"name": "Pizzas", "description": "Wood-fired thin-crust pizzas", "display_order": 5}, token=owner_token)
cat_combos = api("POST", f"/api/v1/outlets/{outlet1_id}/categories", {"name": "Combos & Thalis", "description": "Curated value meals", "display_order": 6}, token=owner_token)
cat_bev = api("POST", f"/api/v1/outlets/{outlet1_id}/categories", {"name": "Beverages", "description": "Coffee, chai & coolers", "availability_schedule": {"windows": [{"days": [1, 2, 3, 4, 5, 6, 7], "start": "07:00", "end": "23:30"}]}, "display_order": 7}, token=owner_token)
cat_desserts = api("POST", f"/api/v1/outlets/{outlet1_id}/categories", {"name": "Desserts", "description": "Warm sweets & sundaes", "display_order": 8}, token=owner_token)
cat_packaged = api("POST", f"/api/v1/outlets/{outlet1_id}/categories", {"name": "Packaged Drinks", "description": "Sealed bottled drinks", "display_order": 9}, token=owner_token)


def add_item(payload: dict):
    return api("POST", f"/api/v1/outlets/{outlet1_id}/items", payload, token=owner_token)


add_item({"category_id": cat_starters["id"], "name": "Crispy Corn Pepper", "short_code": "101", "description": "Golden fried sweet corn tossed with cracked pepper", "dietary_type": "VEG", "tags": ["BESTSELLER", "JAIN"], "prep_time_minutes": 10, "base_price_minor": 19900, "packing_charge_minor": 1500, "gst_rate_bps": 500, "hsn_sac_code": "996331", "kitchen_station": "MAIN", "is_favorite": True, "display_order": 1})
add_item({"category_id": cat_starters["id"], "name": "Egg Chilli Dry", "short_code": "102", "description": "Wok-tossed boiled eggs with bell peppers", "dietary_type": "EGG", "tags": ["SPICY"], "prep_time_minutes": 12, "base_price_minor": 21900, "packing_charge_minor": 1500, "gst_rate_bps": 500, "kitchen_station": "MAIN", "addon_groups": [SPICE_GROUP], "display_order": 2})

paneer_tikka = add_item({
    "category_id": cat_tandoor["id"], "name": "Paneer Tikka", "short_code": "111", "description": "Char-grilled cottage cheese marinated in hung curd", "dietary_type": "VEG", "tags": ["BESTSELLER", "GLUTEN_FREE"], "prep_time_minutes": 15, "base_price_minor": 27900, "packing_charge_minor": 2000, "gst_rate_bps": 500, "kitchen_station": "TANDOOR", "has_variations": True, "is_favorite": True, "addon_groups": [SPICE_GROUP],
    "variations": [
        {"name": "Half", "short_code": "111H", "price_minor": 18900, "display_order": 1},
        {"name": "Full", "short_code": "111F", "price_minor": 27900, "is_default": True, "display_order": 2},
    ],
    "price_overrides": [
        {"variation_index": 1, "section_id": sec_ac["id"], "price_minor": 30900},
        {"variation_index": 1, "channel_code": "DELIVERY", "price_minor": 29900},
    ],
    "display_order": 1,
})
add_item({
    "category_id": cat_tandoor["id"], "name": "Chicken Malai Tikka", "short_code": "112", "description": "Tender chicken coated in cream, cashew & cardamom", "dietary_type": "NON_VEG", "tags": ["MILD", "CHEF_SPECIAL"], "prep_time_minutes": 18, "base_price_minor": 32900, "packing_charge_minor": 2000, "gst_rate_bps": 500, "kitchen_station": "TANDOOR", "has_variations": True,
    "variations": [
        {"name": "Half", "price_minor": 21900, "display_order": 1},
        {"name": "Full", "price_minor": 32900, "is_default": True, "display_order": 2},
    ],
    "display_order": 2,
})

dal_makhani = add_item({
    "category_id": cat_mains["id"], "name": "Dal Makhani", "short_code": "201", "description": "24-hour slow-simmered black lentils with white butter", "dietary_type": "VEG", "tags": ["BESTSELLER", "MILD", "DAIRY"], "prep_time_minutes": 12, "base_price_minor": 24900, "packing_charge_minor": 2000, "gst_rate_bps": 500, "kitchen_station": "MAIN", "has_variations": True, "is_favorite": True, "addon_groups": [SIDES_GROUP],
    "variations": [
        {"name": "Half", "price_minor": 16900, "display_order": 1},
        {"name": "Full", "price_minor": 24900, "is_default": True, "display_order": 2},
    ],
    "display_order": 1,
})
butter_chicken = add_item({
    "category_id": cat_mains["id"], "name": "Butter Chicken", "short_code": "202", "description": "Tandoor-roasted chicken in velvety tomato-butter gravy", "dietary_type": "NON_VEG", "tags": ["BESTSELLER", "CHEF_SPECIAL", "DAIRY"], "prep_time_minutes": 16, "base_price_minor": 34900, "packing_charge_minor": 2500, "gst_rate_bps": 500, "kitchen_station": "MAIN", "has_variations": True, "is_favorite": True, "addon_groups": [SPICE_GROUP, SIDES_GROUP],
    "variations": [
        {"name": "Half", "price_minor": 22900, "display_order": 1},
        {"name": "Full", "price_minor": 34900, "is_default": True, "display_order": 2},
    ],
    "price_overrides": [
        {"variation_index": 1, "section_id": sec_rooftop["id"], "price_minor": 37900},
        {"variation_index": 1, "channel_code": "DELIVERY", "price_minor": 36900},
    ],
    "display_order": 2,
})
add_item({"category_id": cat_mains["id"], "name": "Kadhai Paneer", "short_code": "203", "description": "Paneer & bell peppers in pounded coriander-chilli masala", "dietary_type": "VEG", "tags": ["SPICY"], "prep_time_minutes": 14, "base_price_minor": 26900, "packing_charge_minor": 2000, "gst_rate_bps": 500, "kitchen_station": "MAIN", "addon_groups": [SPICE_GROUP, SIDES_GROUP], "display_order": 3})
add_item({"category_id": cat_mains["id"], "name": "Chef's Special Catch", "short_code": "299", "description": "Market-priced seasonal special", "dietary_type": "NON_VEG", "tags": ["CHEF_SPECIAL"], "base_price_minor": 0, "gst_rate_bps": 500, "kitchen_station": "MAIN", "order_types": ["DINE_IN"], "is_open_price": True, "is_discountable": False, "display_order": 4})

butter_naan = add_item({"category_id": cat_breads["id"], "name": "Butter Naan", "short_code": "301", "description": "Clay-oven flatbread brushed with butter", "dietary_type": "VEG", "tags": ["DAIRY"], "prep_time_minutes": 5, "base_price_minor": 5500, "packing_charge_minor": 500, "gst_rate_bps": 500, "kitchen_station": "TANDOOR", "is_favorite": True, "display_order": 1})
add_item({"category_id": cat_breads["id"], "name": "Garlic Naan", "short_code": "302", "description": "Tandoori naan topped with roasted garlic & coriander", "dietary_type": "VEG", "tags": ["BESTSELLER"], "prep_time_minutes": 6, "base_price_minor": 7000, "packing_charge_minor": 500, "gst_rate_bps": 500, "kitchen_station": "TANDOOR", "display_order": 2})
add_item({
    "category_id": cat_breads["id"], "name": "Hyderabadi Dum Biryani", "short_code": "303", "description": "Basmati rice layered with saffron, herbs & spiced masala", "dietary_type": "NON_VEG", "tags": ["BESTSELLER", "SPICY"], "prep_time_minutes": 18, "base_price_minor": 31900, "packing_charge_minor": 2500, "gst_rate_bps": 500, "kitchen_station": "MAIN", "has_variations": True, "addon_groups": [SPICE_GROUP],
    "variations": [
        {"name": "Half", "price_minor": 21900, "display_order": 1},
        {"name": "Full", "price_minor": 31900, "is_default": True, "display_order": 2},
    ],
    "display_order": 3,
})
jeera_rice = add_item({"category_id": cat_breads["id"], "name": "Jeera Rice", "short_code": "304", "description": "Steamed basmati rice tempered with cumin & ghee", "dietary_type": "VEG", "tags": ["MILD", "GLUTEN_FREE"], "prep_time_minutes": 8, "base_price_minor": 14900, "packing_charge_minor": 1500, "gst_rate_bps": 500, "kitchen_station": "MAIN", "display_order": 4})

add_item({
    "category_id": cat_pizzas["id"], "name": "Farmhouse Pizza", "short_code": "401", "description": "Wood-fired base with peppers, mushrooms & mozzarella", "dietary_type": "VEG", "tags": ["BESTSELLER", "DAIRY"], "prep_time_minutes": 15, "base_price_minor": 34900, "packing_charge_minor": 3000, "packing_charge_mode": "FLAT", "gst_rate_bps": 500, "kitchen_station": "MAIN", "has_variations": True, "has_variation_addons": True,
    "variations": [
        {"name": 'Regular (7")', "price_minor": 24900, "addon_groups": [TOPPINGS_GROUP], "display_order": 1},
        {"name": 'Medium (10")', "price_minor": 34900, "is_default": True, "addon_groups": [TOPPINGS_GROUP], "display_order": 2},
        {"name": 'Large (12")', "price_minor": 47900, "addon_groups": [TOPPINGS_GROUP], "display_order": 3},
    ],
    "display_order": 1,
})

masala_chai = add_item({"category_id": cat_bev["id"], "name": "Masala Chai", "short_code": "501", "description": "Assam tea brewed with ginger & cardamom", "dietary_type": "VEG", "tags": ["BESTSELLER"], "prep_time_minutes": 5, "base_price_minor": 6000, "packing_charge_minor": 1000, "gst_rate_bps": 500, "kitchen_station": "BAR", "is_favorite": True, "display_order": 1})
cold_coffee = add_item({
    "category_id": cat_bev["id"], "name": "Classic Cold Coffee", "short_code": "502", "description": "Chilled espresso blended with milk & vanilla ice cream", "dietary_type": "VEG", "tags": ["DAIRY"], "prep_time_minutes": 5, "base_price_minor": 12900, "packing_charge_minor": 1500, "gst_rate_bps": 500, "kitchen_station": "BAR", "has_variations": True,
    "variations": [
        {"name": "Regular", "price_minor": 12900, "is_default": True, "display_order": 1},
        {"name": "Large", "price_minor": 16900, "display_order": 2},
    ],
    "display_order": 2,
})
add_item({"category_id": cat_bev["id"], "name": "Fresh Lime Soda", "short_code": "503", "description": "Sparkling citrus refresher", "dietary_type": "VEG", "tags": ["VEGAN", "GLUTEN_FREE"], "prep_time_minutes": 3, "base_price_minor": 8900, "gst_rate_bps": 500, "kitchen_station": "BAR", "display_order": 3})
add_item({"category_id": cat_bev["id"], "name": "Seasonal Mango Lassi", "short_code": "504", "description": "Thick Alphonso mango yogurt smoothie", "dietary_type": "VEG", "tags": ["NEW", "DAIRY"], "prep_time_minutes": 4, "base_price_minor": 13900, "gst_rate_bps": 500, "kitchen_station": "BAR", "is_available": False, "display_order": 4})

add_item({"category_id": cat_desserts["id"], "name": "Warm Gulab Jamun (2 pcs)", "short_code": "601", "description": "Dumplings steeped in rose-cardamom syrup", "dietary_type": "VEG", "tags": ["BESTSELLER", "DAIRY"], "prep_time_minutes": 4, "base_price_minor": 9900, "packing_charge_minor": 1000, "gst_rate_bps": 500, "kitchen_station": "DESSERT", "addon_groups": [SCOOPS_GROUP], "display_order": 1})
add_item({"category_id": cat_desserts["id"], "name": "Gulab Jamun by Weight", "short_code": "602", "description": "Fresh box packed by weight", "dietary_type": "VEG", "tags": ["DAIRY"], "allow_decimals": True, "unit_label": "kg", "base_price_minor": 48000, "packing_charge_minor": 2000, "packing_charge_mode": "FLAT", "gst_rate_bps": 500, "kitchen_station": "DESSERT", "order_types": ["TAKEAWAY", "DELIVERY"], "display_order": 2})

add_item({"category_id": cat_packaged["id"], "name": "Mineral Water 1L", "short_code": "701", "description": "Chilled sealed drinking water", "item_kind": "PACKAGED", "dietary_type": "VEG", "tags": ["VEGAN"], "base_price_minor": 3000, "gst_rate_bps": 1800, "is_tax_inclusive": True, "hsn_sac_code": "22011010", "kitchen_station": "BAR", "is_discountable": False, "display_order": 1})
add_item({"category_id": cat_packaged["id"], "name": "Masala Cold Drink (300 ml)", "short_code": "702", "description": "Chilled sparkling bottle", "item_kind": "PACKAGED", "dietary_type": "VEG", "tags": ["VEGAN"], "base_price_minor": 6000, "gst_rate_bps": 1800, "is_tax_inclusive": True, "hsn_sac_code": "22021090", "kitchen_station": "BAR", "display_order": 2})

menu1 = api("GET", f"/api/v1/outlets/{outlet1_id}/menu", token=owner_token)
vars_by_item1 = {}
for v in menu1.get("menu_item_variations", []):
    vars_by_item1.setdefault(v["menu_item_id"], []).append(v)

add_item({
    "category_id": cat_combos["id"], "name": "Executive Veg Thali Combo", "short_code": "801", "description": "Solo meal: main, bread/rice & beverage", "item_type": "COMBO", "dietary_type": "VEG", "tags": ["BESTSELLER"], "prep_time_minutes": 15, "base_price_minor": 29900, "packing_charge_minor": 2500, "packing_charge_mode": "FLAT", "gst_rate_bps": 500, "kitchen_station": "MAIN", "is_favorite": True,
    "menu_item_combo_groups": [
        {"name": "Choose Main", "min_select": 1, "max_select": 1, "display_order": 1, "items": [{"menu_item_id": dal_makhani["id"], "menu_item_variation_id": next((v["id"] for v in vars_by_item1.get(dal_makhani["id"], []) if v["name"] == "Half"), None), "price_delta_minor": 0, "is_default": True, "display_order": 1}]},
        {"name": "Choose Bread or Rice", "min_select": 1, "max_select": 1, "display_order": 2, "items": [{"menu_item_id": butter_naan["id"], "price_delta_minor": 0, "is_default": True, "display_order": 1}, {"menu_item_id": jeera_rice["id"], "price_delta_minor": 3000, "display_order": 2}]},
        {"name": "Choose Beverage", "min_select": 1, "max_select": 1, "display_order": 3, "items": [{"menu_item_id": masala_chai["id"], "price_delta_minor": 0, "is_default": True, "display_order": 1}, {"menu_item_id": cold_coffee["id"], "price_delta_minor": 4000, "display_order": 2}]},
    ],
    "display_order": 1,
})
add_item({
    "category_id": cat_combos["id"], "name": "Weekend Family Feast", "short_code": "802", "description": "Serves 4: starter, signature curry & breads", "item_type": "COMBO", "dietary_type": "NON_VEG", "tags": ["CHEF_SPECIAL"], "prep_time_minutes": 25, "base_price_minor": 89900, "packing_charge_minor": 4000, "packing_charge_mode": "FLAT", "gst_rate_bps": 500, "kitchen_station": "MAIN",
    "menu_item_combo_groups": [
        {"name": "Starter", "min_select": 1, "max_select": 1, "display_order": 1, "items": [{"menu_item_id": paneer_tikka["id"], "menu_item_variation_id": next((v["id"] for v in vars_by_item1.get(paneer_tikka["id"], []) if v["name"] == "Full"), None), "price_delta_minor": 0, "is_default": True, "display_order": 1}]},
        {"name": "Main Curry", "min_select": 1, "max_select": 1, "display_order": 2, "items": [{"menu_item_id": butter_chicken["id"], "menu_item_variation_id": next((v["id"] for v in vars_by_item1.get(butter_chicken["id"], []) if v["name"] == "Full"), None), "price_delta_minor": 0, "is_default": True, "display_order": 1}, {"menu_item_id": butter_chicken["id"], "menu_item_variation_id": next((v["id"] for v in vars_by_item1.get(butter_chicken["id"], []) if v["name"] == "Half"), None), "price_delta_minor": 0, "display_order": 2}]},
    ],
    "display_order": 2,
})

# Outlet #2: Koramangala Cafe (independent café menu & seating)
outlet2 = api("POST", "/api/v1/outlets", {
    "trade_name": CAFE_NAME,
    "legal_name": f"{BUSINESS_NAME} Pvt Ltd",
    "outlet_type": "CAFE",
    "address_line1": "80 Feet Road, Koramangala 4th Block",
    "city": CITY,
    "state_name": STATE,
    "pincode": "560034",
    "phone": OWNER_PHONE,
}, token=owner_token)
outlet2_id = outlet2["id"]
outlet2_code = outlet2["outlet_code"]

run_psql(f"""
BEGIN;
UPDATE outlet_licenses ol
SET plan_id = lp.id,
    status = 'ACTIVE',
    starts_at = {sql_ts(now_utc)},
    valid_until = {sql_ts(valid_until_utc)},
    grace_until = {sql_ts(grace_until_utc)},
    license_version = ol.license_version + 1,
    updated_by_user_id = {sql_str(owner_id)}
FROM license_plans lp
WHERE ol.outlet_id = {sql_str(outlet2_id)} AND lp.code = {sql_str(PLAN_CODE)};

INSERT INTO license_transactions (id, tenant_id, outlet_id, outlet_license_id, plan_id, action, duration_days, base_amount_minor, discount_minor, gst_amount_minor, total_amount_minor, is_complimentary, payment_mode, receipt_number, new_valid_until, notes, performed_by_user_id)
SELECT {sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet2_id)}, ol.id, lp.id, 'ACTIVATE', 365, 0, 0, 0, 0, TRUE, 'DEMO_SEED', 'DEMO-0002', {sql_ts(valid_until_utc)}, 'Demo showcase second outlet', {sql_str(owner_id)}
FROM outlet_licenses ol
JOIN license_plans lp ON lp.code = {sql_str(PLAN_CODE)}
WHERE ol.outlet_id = {sql_str(outlet2_id)} LIMIT 1;
COMMIT;
""")
api("POST", f"/api/v1/outlets/{outlet2_id}/complete-setup", {
    "outlet_type": "CAFE",
    "trade_name": CAFE_NAME,
    "legal_name": f"{BUSINESS_NAME} Pvt Ltd",
    "address_line1": "80 Feet Road, Koramangala 4th Block",
    "city": CITY,
    "state_name": STATE,
    "pincode": "560034",
    "phone": OWNER_PHONE,
    "enabled_channels": ["DINE_IN", "TAKEAWAY"],
}, token=owner_token)

sec_cafe = api("POST", f"/api/v1/outlets/{outlet2_id}/sections", {"name": "Café Seating", "service_charge_enabled": False, "service_charge_bps": 0, "display_order": 1}, token=owner_token)
api("POST", f"/api/v1/outlets/{outlet2_id}/tables/bulk", {"section_id": sec_cafe["id"], "prefix": "C", "start_num": 1, "end_num": 6, "capacity": 2}, token=owner_token)

cafe_cat_bev = api("POST", f"/api/v1/outlets/{outlet2_id}/categories", {"name": "Beverages", "display_order": 1}, token=owner_token)
cafe_cat_snacks = api("POST", f"/api/v1/outlets/{outlet2_id}/categories", {"name": "Snacks", "display_order": 2}, token=owner_token)
cafe_cat_desserts = api("POST", f"/api/v1/outlets/{outlet2_id}/categories", {"name": "Desserts", "display_order": 3}, token=owner_token)
for cafe_item in [
    {"category_id": cafe_cat_bev["id"], "name": "Masala Chai", "short_code": "101", "dietary_type": "VEG", "tags": ["BESTSELLER"], "prep_time_minutes": 5, "base_price_minor": 6000, "gst_rate_bps": 500, "kitchen_station": "BAR", "is_favorite": True, "display_order": 1},
    {"category_id": cafe_cat_bev["id"], "name": "Classic Cold Coffee", "short_code": "102", "dietary_type": "VEG", "tags": ["DAIRY"], "prep_time_minutes": 5, "base_price_minor": 12900, "gst_rate_bps": 500, "kitchen_station": "BAR", "display_order": 2},
    {"category_id": cafe_cat_bev["id"], "name": "Fresh Lime Soda", "short_code": "103", "dietary_type": "VEG", "tags": ["VEGAN", "GLUTEN_FREE"], "prep_time_minutes": 3, "base_price_minor": 8900, "gst_rate_bps": 500, "kitchen_station": "BAR", "display_order": 3},
    {"category_id": cafe_cat_snacks["id"], "name": "Paneer Puff", "short_code": "201", "dietary_type": "VEG", "tags": ["BESTSELLER"], "prep_time_minutes": 6, "base_price_minor": 7500, "gst_rate_bps": 500, "kitchen_station": "MAIN", "display_order": 1},
    {"category_id": cafe_cat_snacks["id"], "name": "Club Sandwich", "short_code": "202", "dietary_type": "VEG", "tags": ["BESTSELLER"], "prep_time_minutes": 10, "base_price_minor": 16900, "gst_rate_bps": 500, "kitchen_station": "MAIN", "display_order": 2},
    {"category_id": cafe_cat_desserts["id"], "name": "Chocolate Brownie", "short_code": "301", "dietary_type": "VEG", "tags": ["DAIRY"], "prep_time_minutes": 4, "base_price_minor": 13900, "gst_rate_bps": 500, "kitchen_station": "DESSERT", "display_order": 1},
]:
    api("POST", f"/api/v1/outlets/{outlet2_id}/items", cafe_item, token=owner_token)

# Fetch final menus & floorplans for realistic historical orders
menu1 = api("GET", f"/api/v1/outlets/{outlet1_id}/menu", token=owner_token)
menu2 = api("GET", f"/api/v1/outlets/{outlet2_id}/menu", token=owner_token)
fp1 = api("GET", f"/api/v1/outlets/{outlet1_id}/floorplan", token=owner_token)
fp2 = api("GET", f"/api/v1/outlets/{outlet2_id}/floorplan", token=owner_token)

# POS Staff Accounts (strictly unique per outlet)
roles = api("GET", "/api/v1/roles", token=owner_token)
role_by_name = {r["name"]: r["id"] for r in roles}
for oid, uname, fname, phone, rname, pw in [
    (outlet1_id, "manager1", "Priya Nair", "9876543211", "Manager", "manager123"),
    (outlet1_id, "biller1", "Arjun Rao", "9876543212", "Biller", "biller123"),
    (outlet1_id, "captain1", "Kiran Shetty", "9876543213", "Captain", "captain123"),
    (outlet1_id, "chef1", "Meera Menon", "9876543214", "Chef", "chef123"),
    (outlet2_id, "manager1", "Priya Nair", "9876543211", "Manager", "manager123"),
]:
    if rname in role_by_name:
        api(
            "POST",
            "/api/v1/staff",
            {
                "outlet_id": oid,
                "username": uname,
                "full_name": fname,
                "phone": phone,
                "password": pw,
                "role_id": role_by_name[rname],
            },
            token=owner_token,
        )

# Revoke temporary seeding session
api("POST", "/api/v1/auth/logout-all", token=owner_token)

# =====================================================================
# Step 6: Seed Realistic Operational History into PostgreSQL 19
# =====================================================================
print(f"[6/6] Seeding {DAYS_HISTORY} days of realistic orders, invoices, payments, shifts, Z-reports, customers & audit logs...")

now_ist = datetime.datetime.now(IST)
today_ist = now_ist.date()

sql_lines = ["BEGIN;"]

# Helper to build realistic sellable menu pool per outlet
def build_item_pool(menu_bundle: dict, cafe_mode: bool):
    vars_map = {}
    for v in menu_bundle.get("menu_item_variations", []):
        vars_map.setdefault(v["menu_item_id"], []).append(v)

    pool = []
    for it in menu_bundle.get("items", []):
        if it.get("is_open_price") or not it.get("is_available", True):
            continue
        if it.get("allow_decimals"):
            continue
        name = it["name"]
        cat = it.get("category_name", "")
        is_pkg = it.get("item_kind") == "PACKAGED"
        tax_bps = 1800 if is_pkg else 500
        # Realistic popularity weighting
        w = 3
        if any(t in (it.get("tags") or []) for t in ("BESTSELLER",)):
            w += 4
        if it.get("is_favorite"):
            w += 2
        if cafe_mode:
            if cat in ("Beverages", "Pizzas", "Desserts"):
                w += 6
            elif cat in ("Main Course", "Breads & Rice"):
                w = max(1, w - 3)
        else:
            if cat in ("Main Course", "Breads & Rice", "Tandoor Starters", "Combos & Thalis"):
                w += 4

        vs = vars_map.get(it["id"], [])
        if vs:
            for v in vs:
                pool.append({
                    "menu_item_id": it["id"],
                    "menu_item_variation_id": v["id"],
                    "variation_name": v["name"],
                    "item_name": f"{name} ({v['name']})",
                    "category_name": cat,
                    "dietary_type": it["dietary_type"],
                    "kitchen_station": it.get("kitchen_station", "MAIN"),
                    "unit_price_minor": int(v["price_minor"]),
                    "tax_bps": tax_bps,
                    "tax_inclusive": bool(is_pkg),
                    "weight": w,
                })
        else:
            pool.append({
                "menu_item_id": it["id"],
                "menu_item_variation_id": None,
                "variation_name": None,
                "item_name": name,
                "category_name": cat,
                "dietary_type": it["dietary_type"],
                "kitchen_station": it.get("kitchen_station", "MAIN"),
                "unit_price_minor": int(it["base_price_minor"]),
                "tax_bps": tax_bps,
                "tax_inclusive": bool(is_pkg),
                "weight": w,
            })
    return pool


# Realistic Indian customers & corporate Khata accounts (Outlet 1)
b2b_gstins = [
    make_valid_gstin("29AADCB2230M1Z"),
    make_valid_gstin("29AAACT2727Q1Z"),
    make_valid_gstin("29AABCS1429B1Z"),
]

customer_specs = [
    ("Rohan Kulkarni", "+919845011101", "rohan.k@example.com", None, False, 0, "Prefers AC dining"),
    ("Ananya Sharma", "+919845011102", "ananya.s@example.com", None, False, 0, "Jain options regular"),
    ("Vikram Desai", "+919845011103", "vikram.d@example.com", None, True, 1500000, "Monthly family Khata"),
    ("Sneha Iyer", "+919845011104", "sneha.iyer@example.com", None, False, 0, "Loves Masala Chai"),
    ("Karan Malhotra", "+919845011105", "karan.m@example.com", None, True, 1000000, "Weekend regular"),
    ("Divya Menon", "+919845011106", "divya.m@example.com", None, False, 0, "Birthday VIP"),
    ("Indiranagar Tech Labs", "+918040112201", "accounts@inditech.example", b2b_gstins[0], True, 5000000, "Corporate lunch billing"),
    ("Vertex Design Studio", "+918040112202", "finance@vertexdesign.example", b2b_gstins[1], True, 3500000, "Team dinners"),
    ("BluePeak Consulting", "+918040112203", "ap@bluepeak.example", b2b_gstins[2], True, 4000000, "Monthly settlement"),
    ("Neha Joshi", "+919845011109", "neha.j@example.com", None, False, 0, "Delivery regular"),
]

customer_ids_o1 = []
b2b_customers = []
credit_customers = []

for cname, phone, email, gstin, allow_cr, limit_minor, notes in customer_specs:
    cid = str(uuid.uuid4())
    customer_ids_o1.append((cid, cname, phone, gstin))
    if gstin:
        b2b_customers.append((cid, cname, phone, gstin))
    if allow_cr:
        credit_customers.append((cid, cname, phone, gstin))
    created_dt = datetime.datetime.combine(today_ist - datetime.timedelta(days=rng.randint(25, 60)), datetime.time(11, 0), tzinfo=IST)
    sql_lines.append(
        f"INSERT INTO customers (id, tenant_id, outlet_id, display_name, phone, email, gstin, credit_limit_minor, credit_balance_minor, is_credit_allowed, is_blocked, notes, created_at) "
        f"VALUES ({sql_str(cid)}, {sql_str(tenant_id)}, {sql_str(outlet1_id)}, {sql_str(cname)}, {sql_str(phone)}, {sql_str(email)}, {sql_str(gstin)}, {limit_minor}, 0, {'TRUE' if allow_cr else 'FALSE'}, FALSE, {sql_str(notes)}, {sql_ts(created_dt)});"
    )

# Reservations & Waitlist (Outlet 1)
tables1 = fp1.get("tables", [])
table_pool_ids = [t["id"] for t in tables1]
for idx, (gname, gphone, psize, day_delta, hh, mm, status, note) in enumerate([
    ("Suresh Patel", "+919880100001", 6, 0, 20, 0, "BOOKED", "Anniversary table near window"),
    ("Meghna Kapoor", "+919880100002", 4, 0, 19, 30, "BOOKED", "High chair requested"),
    ("Rahul Verma", "+919880100003", 8, 1, 20, 30, "BOOKED", "Team dinner — pre-order starters"),
    ("Pooja Bhat", "+919880100004", 2, 0, 13, 15, "COMPLETED", "Lunch window"),
    ("Arvind Krishnan", "+919880100005", 4, -1, 20, 0, "COMPLETED", "AC Dining"),
    ("Nikhil Jain", "+919880100006", 4, -2, 19, 45, "NO_SHOW", "Did not answer confirmation"),
]):
    rid = str(uuid.uuid4())
    rdt = datetime.datetime.combine(today_ist + datetime.timedelta(days=day_delta), datetime.time(hh, mm), tzinfo=IST)
    tid = table_pool_ids[idx % len(table_pool_ids)] if table_pool_ids else None
    sql_lines.append(
        f"INSERT INTO reservations (id, tenant_id, outlet_id, guest_name, guest_phone, party_size, reserved_for, table_id, status, notes, created_at) "
        f"VALUES ({sql_str(rid)}, {sql_str(tenant_id)}, {sql_str(outlet1_id)}, {sql_str(gname)}, {sql_str(gphone)}, {psize}, {sql_ts(rdt)}, {sql_str(tid)}, {sql_str(status)}, {sql_str(note)}, {sql_ts(rdt - datetime.timedelta(hours=4))});"
    )

for gname, gphone, psize, wait_min, status, note in [
    ("Siddharth Rao", "+919900200001", 3, 15, "WAITING", "Prefer Main Hall"),
    ("Tanvi Deshmukh", "+919900200002", 2, 10, "WAITING", "Outdoor if available"),
    ("Gaurav Gupta", "+919900200003", 5, 25, "SEATED", "Seated at R2"),
    ("Aditi Nair", "+919900200004", 2, 15, "LEFT", "Could not wait"),
]:
    wid = str(uuid.uuid4())
    wdt = now_ist - datetime.timedelta(minutes=rng.randint(5, 45))
    sql_lines.append(
        f"INSERT INTO waitlist_entries (id, tenant_id, outlet_id, guest_name, guest_phone, party_size, quoted_wait_minutes, status, notes, created_at) "
        f"VALUES ({sql_str(wid)}, {sql_str(tenant_id)}, {sql_str(outlet1_id)}, {sql_str(gname)}, {sql_str(gphone)}, {psize}, {wait_min}, {sql_str(status)}, {sql_str(note)}, {sql_ts(wdt)});"
    )

# Counters for summary
stats = {
    "orders": 0,
    "invoices": 0,
    "payments": 0,
    "kots": 0,
    "shifts": 0,
    "z_reports": 0,
    "audit_logs": 0,
    "credit_balance_by_cust": {},
}

# Realistic Indian restaurant service-hour buckets
HOUR_SLOTS = [
    (11, 2), (12, 6), (13, 11), (14, 9), (15, 4),
    (16, 3), (17, 5), (18, 7), (19, 12), (20, 15), (21, 13), (22, 7),
]
HOUR_POP = [h for h, w in HOUR_SLOTS for _ in range(w)]


def seed_outlet_history(outlet_id: str, outlet_code: str, hostname: str, menu_bundle: dict, fp_bundle: dict, cafe_mode: bool):
    pool = build_item_pool(menu_bundle, cafe_mode)
    weights = [p["weight"] for p in pool]
    tables = fp_bundle.get("tables", [])
    staff_names = ["Arjun Rao", "Priya Nair", "Kiran Shetty"] if not cafe_mode else ["Priya Nair", "Arjun Rao"]

    # Mark Master Station as ACTIVE with realistic metadata (keeps device_pubkey_b64 NULL so dev pairing still works)
    paired_dt = datetime.datetime.combine(today_ist - datetime.timedelta(days=40), datetime.time(10, 15), tzinfo=IST)
    last_seen = now_ist - datetime.timedelta(minutes=2 if not cafe_mode else 6)
    sql_lines.append(
        f"""
        UPDATE outlet_master_stations
        SET status = 'ACTIVE',
            hostname = {sql_str(hostname)},
            os_info = 'Windows 11 Pro 24H2',
            app_version = '0.1.0',
            last_ip = {sql_str('192.168.1.24' if not cafe_mode else '192.168.1.41')},
            last_seen_at = {sql_ts(last_seen)},
            paired_at = {sql_ts(paired_dt)}
        WHERE outlet_id = {sql_str(outlet_id)};
        """
    )
    sql_lines.append(
        f"""
        INSERT INTO master_station_events (id, tenant_id, outlet_id, station_id, event_type, hostname, ip_address, actor_role, reason, created_at)
        SELECT {sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, id, 'LINKED', {sql_str(hostname)}, {sql_str('192.168.1.24' if not cafe_mode else '192.168.1.41')}, 'TENANT_OWNER', 'Initial counter setup', {sql_ts(paired_dt)}
        FROM outlet_master_stations WHERE outlet_id = {sql_str(outlet_id)};
        """
    )

    order_seq = 1
    inv_seq = 1
    kot_seq = 1
    prefix = "IND" if not cafe_mode else "KOR"

    channels = ["DINE_IN", "TAKEAWAY", "DELIVERY"] if not cafe_mode else ["DINE_IN", "TAKEAWAY"]
    chan_weights = [58, 24, 18] if not cafe_mode else [48, 52]
    tenders = ["UPI", "CARD", "CASH", "CREDIT"] if not cafe_mode else ["UPI", "CARD", "CASH"]
    tender_weights = [48, 25, 22, 5] if not cafe_mode else [58, 24, 18]

    for days_ago in range(DAYS_HISTORY - 1, -1, -1):
        bdate = today_ist - datetime.timedelta(days=days_ago)
        dow = bdate.weekday()  # 0=Mon .. 6=Sun
        weekend_mult = 1.55 if dow in (4, 5, 6) else (0.9 if dow == 1 else 1.0)
        base_orders = 17 if not cafe_mode else 10
        target_orders = max(4, int(round(base_orders * weekend_mult * rng.uniform(0.82, 1.22))))

        # On today, only generate orders before current hour so timestamps are never in the future
        is_today = days_ago == 0
        if is_today:
            max_hour = max(11, min(22, now_ist.hour))
            target_orders = max(5, min(target_orders, int(round(target_orders * max(0.35, (now_ist.hour - 9) / 13.0)))))
        else:
            max_hour = 22

        day_bill_nums = []
        day_gross = 0
        day_tax = 0
        day_disc = 0
        day_cash_sales = 0
        day_tenders = {}

        # Generate orders chronologically within the day
        order_times = []
        for _ in range(target_orders):
            valid_hours = [h for h in HOUR_POP if h <= max_hour] or [11]
            hh = rng.choice(valid_hours)
            mm = rng.randint(0, 58)
            dt = datetime.datetime.combine(bdate, datetime.time(hh, mm), tzinfo=IST)
            if is_today and dt >= now_ist:
                dt = now_ist - datetime.timedelta(minutes=rng.randint(3, 25))
            order_times.append(dt)
        order_times.sort()

        for odt in order_times:
            oid = str(uuid.uuid4())
            iid = str(uuid.uuid4())
            order_no = f"ORD-{prefix}-{order_seq:05d}"
            inv_no = f"INV/{prefix}/26-27/{inv_seq:05d}"
            kot_no = f"K-{prefix}-{kot_seq:05d}"
            order_seq += 1
            inv_seq += 1
            kot_seq += 1

            channel = rng.choices(channels, weights=chan_weights, k=1)[0]
            tbl = rng.choice(tables) if (channel == "DINE_IN" and tables) else None
            staff = rng.choice(staff_names)

            is_b2b = (not cafe_mode) and b2b_customers and rng.random() < 0.06
            cust = rng.choice(b2b_customers) if is_b2b else (rng.choice(customer_ids_o1) if (not cafe_mode and rng.random() < 0.25) else None)
            is_cancelled = rng.random() < 0.03

            # Choose 1-4 distinct items
            n_items = rng.choices([1, 2, 3, 4], weights=[22, 42, 24, 12], k=1)[0]
            chosen = rng.choices(pool, weights=weights, k=n_items)

            subtotal_minor = 0
            tax_minor = 0
            tax_buckets = {}
            line_items_json = []
            kot_items_json = []
            item_sql_lines = []

            for line_idx, item in enumerate(chosen):
                qty = rng.choices([1, 2, 3], weights=[72, 22, 6], k=1)[0]
                qty_th = qty * 1000
                unit_p = item["unit_price_minor"]
                line_gross = unit_p * qty
                rate_bps = item["tax_bps"]
                is_incl = item["tax_inclusive"]

                if is_incl:
                    taxable = int(round(line_gross * 10000 / (10000 + rate_bps)))
                    ltax = line_gross - taxable
                else:
                    taxable = line_gross
                    ltax = int(round(taxable * rate_bps / 10000))

                is_void = (not is_cancelled) and (line_idx == len(chosen) - 1) and len(chosen) >= 2 and rng.random() < 0.035
                is_comp = (not is_cancelled) and (not is_void) and rng.random() < 0.015

                oi_id = str(uuid.uuid4())
                k_status = "VOID" if is_void else "SERVED"
                inv_qty_th = 0 if (is_void or is_cancelled) else qty_th

                item_sql_lines.append(
                    f"INSERT INTO order_items (id, tenant_id, outlet_id, order_id, menu_item_id, menu_item_variation_id, variation_name, item_name, category_name, dietary_type, kitchen_station, unit_price_minor, quantity_thousandths, tax_rate_bps, is_tax_inclusive, is_discountable, is_complimentary, kitchen_status, void_reason, approved_by_name, created_at) "
                    f"VALUES ({sql_str(oi_id)}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, {sql_str(oid)}, {sql_str(item['menu_item_id'])}, {sql_str(item['menu_item_variation_id'])}, {sql_str(item['variation_name'])}, {sql_str(item['item_name'])}, {sql_str(item['category_name'])}, {sql_str(item['dietary_type'])}, {sql_str(item['kitchen_station'])}, {unit_p}, {qty_th}, {rate_bps}, {'TRUE' if is_incl else 'FALSE'}, TRUE, {'TRUE' if is_comp else 'FALSE'}, {sql_str(k_status)}, {sql_str('Guest changed mind' if is_void else None)}, {sql_str('Priya Nair' if (is_void or is_comp) else None)}, {sql_ts(odt)});"
                )

                if is_void:
                    stats["audit_logs"] += 1
                    item_sql_lines.append(
                        f"INSERT INTO pos_audit_logs (id, tenant_id, outlet_id, action, entity_type, entity_id, actor_name, approved_by_name, reason, metadata, created_at) "
                        f"VALUES ({sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, 'VOID_ITEM', 'order_item', {sql_str(oi_id)}, {sql_str(staff)}, 'Priya Nair', 'Guest changed mind', {sql_json({'item_name': item['item_name'], 'amount_minor': line_gross})}, {sql_ts(odt + datetime.timedelta(minutes=4))});"
                    )
                    continue

                if is_comp:
                    stats["audit_logs"] += 1
                    item_sql_lines.append(
                        f"INSERT INTO pos_audit_logs (id, tenant_id, outlet_id, action, entity_type, entity_id, actor_name, approved_by_name, reason, metadata, created_at) "
                        f"VALUES ({sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, 'COMP_ITEM', 'order_item', {sql_str(oi_id)}, {sql_str(staff)}, 'Priya Nair', 'Guest recovery', {sql_json({'item_name': item['item_name'], 'amount_minor': line_gross})}, {sql_ts(odt + datetime.timedelta(minutes=8))});"
                    )
                    continue

                subtotal_minor += taxable
                tax_minor += ltax
                half_bps = rate_bps // 2
                cgst_amt = ltax // 2
                sgst_amt = ltax - cgst_amt
                for comp_lbl, comp_amt in [(f"CGST {half_bps / 100:.1f}%", cgst_amt), (f"SGST {half_bps / 100:.1f}%", sgst_amt)]:
                    b = tax_buckets.setdefault((comp_lbl, half_bps), [0, 0])
                    b[0] += taxable
                    b[1] += comp_amt

                line_items_json.append({
                    "menu_item_id": item["menu_item_id"],
                    "item_name": item["item_name"],
                    "quantity_thousandths": qty_th,
                    "unit_price_minor": unit_p,
                    "amount_minor": taxable,
                })
                kot_items_json.append({"name": item["item_name"], "qty": qty, "station": item["kitchen_station"]})

            if not line_items_json:
                # Guarantee at least one non-void line item per invoice
                fallback = chosen[0]
                taxable = fallback["unit_price_minor"]
                ltax = int(round(taxable * fallback["tax_bps"] / 10000))
                subtotal_minor = taxable
                tax_minor = ltax
                half_bps = fallback["tax_bps"] // 2
                tax_buckets[(f"CGST {half_bps / 100:.1f}%", half_bps)] = [taxable, ltax // 2]
                tax_buckets[(f"SGST {half_bps / 100:.1f}%", half_bps)] = [taxable, ltax - ltax // 2]
                line_items_json.append({"menu_item_id": fallback["menu_item_id"], "item_name": fallback["item_name"], "quantity_thousandths": 1000, "unit_price_minor": taxable, "amount_minor": taxable})
                kot_items_json.append({"name": fallback["item_name"], "qty": 1, "station": fallback["kitchen_station"]})

            disc_minor = 0
            if (not is_cancelled) and subtotal_minor >= 40000 and rng.random() < 0.12:
                pct = rng.choice([5, 10])
                disc_minor = int(round(subtotal_minor * pct / 100))
                # Proportionally reduce tax on pre-tax discount
                ratio = max(0.0, (subtotal_minor - disc_minor) / max(1, subtotal_minor))
                tax_minor = int(round(tax_minor * ratio))
                for k in tax_buckets:
                    tax_buckets[k][0] = int(round(tax_buckets[k][0] * ratio))
                    tax_buckets[k][1] = int(round(tax_buckets[k][1] * ratio))

            raw_grand = max(0, subtotal_minor - disc_minor + tax_minor)
            grand_minor, round_off = round_nearest_whole(raw_grand)

            tax_breakdown_json = [
                {"label": lbl, "rate_bps": rbps, "taxable_minor": tv[0], "amount_minor": tv[1]}
                for (lbl, rbps), tv in sorted(tax_buckets.items())
            ]

            order_status = "CANCELLED" if is_cancelled else "CLOSED"
            inv_status = "CANCELLED" if is_cancelled else "PAID"
            reprint_cnt = 1 if (not is_cancelled and rng.random() < 0.04) else 0
            closed_dt = odt + datetime.timedelta(minutes=rng.randint(18, 48))

            sql_lines.append(
                f"INSERT INTO orders (id, tenant_id, outlet_id, order_number, order_channel_code, table_id, table_code, customer_id, guest_name, guest_phone, status, discount_minor, created_by_name, created_at, updated_at) "
                f"VALUES ({sql_str(oid)}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, {sql_str(order_no)}, {sql_str(channel)}, {sql_str(tbl['id'] if tbl else None)}, {sql_str(tbl['table_code'] if tbl else None)}, {sql_str(cust[0] if cust else None)}, {sql_str(cust[1] if cust else '')}, {sql_str(cust[2] if cust else '')}, {sql_str(order_status)}, {disc_minor}, {sql_str(staff)}, {sql_ts(odt)}, {sql_ts(closed_dt)});"
            )
            stats["orders"] += 1
            sql_lines.extend(item_sql_lines)

            sql_lines.append(
                f"INSERT INTO kitchen_order_tickets (id, tenant_id, outlet_id, order_id, kot_number, kot_type, kitchen_status, items, created_by_name, created_at) "
                f"VALUES ({sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, {sql_str(oid)}, {sql_str(kot_no)}, 'NEW', 'SERVED', {sql_json(kot_items_json)}, {sql_str(staff)}, {sql_ts(odt + datetime.timedelta(minutes=1))});"
            )
            stats["kots"] += 1

            sql_lines.append(
                f"INSERT INTO invoices (id, tenant_id, outlet_id, order_id, invoice_number, invoice_type, subtotal_minor, discount_minor, charges_minor, tax_minor, round_off_minor, grand_total_minor, paid_minor, refunded_minor, tax_breakdown, line_items, status, supply_type, buyer_gstin, customer_id, reprint_count, created_by_name, created_at, updated_at) "
                f"VALUES ({sql_str(iid)}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, {sql_str(oid)}, {sql_str(inv_no)}, 'TAX_INVOICE', {subtotal_minor}, {disc_minor}, 0, {tax_minor}, {round_off}, {grand_minor}, {0 if is_cancelled else grand_minor}, 0, {sql_json(tax_breakdown_json)}, {sql_json(line_items_json)}, {sql_str(inv_status)}, {sql_str('B2B' if is_b2b else 'B2C')}, {sql_str(cust[3] if (is_b2b and cust) else None)}, {sql_str(cust[0] if cust else None)}, {reprint_cnt}, {sql_str(staff)}, {sql_ts(closed_dt)}, {sql_ts(closed_dt)});"
            )
            stats["invoices"] += 1

            if disc_minor > 0:
                stats["audit_logs"] += 1
                sql_lines.append(
                    f"INSERT INTO pos_audit_logs (id, tenant_id, outlet_id, action, entity_type, entity_id, actor_name, approved_by_name, reason, metadata, created_at) "
                    f"VALUES ({sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, 'ORDER_DISCOUNT', 'invoice', {sql_str(iid)}, {sql_str(staff)}, 'Priya Nair', 'Regular guest discount', {sql_json({'invoice_number': inv_no, 'discount_minor': disc_minor})}, {sql_ts(closed_dt)});"
                )
            if reprint_cnt > 0:
                stats["audit_logs"] += 1
                sql_lines.append(
                    f"INSERT INTO pos_audit_logs (id, tenant_id, outlet_id, action, entity_type, entity_id, actor_name, reason, metadata, created_at) "
                    f"VALUES ({sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, 'BILL_REPRINT', 'invoice', {sql_str(iid)}, {sql_str(staff)}, 'Customer requested extra copy', {sql_json({'invoice_number': inv_no})}, {sql_ts(closed_dt + datetime.timedelta(minutes=2))});"
                )

            if not is_cancelled:
                tender = rng.choices(tenders, weights=tender_weights, k=1)[0]
                if tender == "CREDIT" and not credit_customers:
                    tender = "UPI"
                pay_cust = rng.choice(credit_customers) if tender == "CREDIT" else cust
                tip = rng.choice([0, 0, 0, 0, 2000, 5000]) if tender in ("UPI", "CARD") else 0
                psp_ref = f"UPI{rng.randint(100000000, 999999999)}" if tender == "UPI" else (f"POS{rng.randint(100000, 999999)}" if tender == "CARD" else None)

                sql_lines.append(
                    f"INSERT INTO payments (id, tenant_id, outlet_id, invoice_id, order_id, payment_type, tender_type, amount_minor, tendered_minor, tip_minor, psp_ref, customer_id, created_by_name, created_at) "
                    f"VALUES ({sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, {sql_str(iid)}, {sql_str(oid)}, 'PAYMENT', {sql_str(tender)}, {grand_minor}, {grand_minor}, {tip}, {sql_str(psp_ref)}, {sql_str(pay_cust[0] if pay_cust else None)}, {sql_str(staff)}, {sql_ts(closed_dt)});"
                )
                stats["payments"] += 1

                if tender == "CREDIT" and pay_cust:
                    cid = pay_cust[0]
                    sql_lines.append(
                        f"INSERT INTO customer_ledger_entries (id, tenant_id, outlet_id, customer_id, entry_type, amount_minor, reference_id, notes, created_by_name, created_at) "
                        f"VALUES ({sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, {sql_str(cid)}, 'DEBIT_SALE', {grand_minor}, {sql_str(iid)}, {sql_str(f'Bill {inv_no}')}, {sql_str(staff)}, {sql_ts(closed_dt)});"
                    )
                    stats["credit_balance_by_cust"][cid] = stats["credit_balance_by_cust"].get(cid, 0) + grand_minor

                # Occasional partial refund for realistic reporting
                if rng.random() < 0.015:
                    ref_amt = min(grand_minor, rng.choice([5000, 10000, grand_minor]))
                    sql_lines.append(
                        f"INSERT INTO payments (id, tenant_id, outlet_id, invoice_id, order_id, payment_type, tender_type, amount_minor, tip_minor, created_by_name, created_at) "
                        f"VALUES ({sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, {sql_str(iid)}, {sql_str(oid)}, 'REFUND', {sql_str(tender)}, {ref_amt}, 0, 'Priya Nair', {sql_ts(closed_dt + datetime.timedelta(minutes=15))});"
                    )
                    stats["payments"] += 1
                    stats["audit_logs"] += 1
                    sql_lines.append(
                        f"INSERT INTO pos_audit_logs (id, tenant_id, outlet_id, action, entity_type, entity_id, actor_name, approved_by_name, reason, metadata, created_at) "
                        f"VALUES ({sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, 'INVOICE_REFUNDED', 'invoice', {sql_str(iid)}, 'Priya Nair', 'Priya Nair', 'Order quality issue', {sql_json({'invoice_number': inv_no, 'refund_minor': ref_amt})}, {sql_ts(closed_dt + datetime.timedelta(minutes=15))});"
                    )

                day_bill_nums.append(inv_no)
                day_gross += grand_minor
                day_tax += tax_minor
                day_disc += disc_minor
                day_tenders[tender] = day_tenders.get(tender, 0) + grand_minor
                if tender == "CASH":
                    day_cash_sales += grand_minor

        # Cash shifts & Z-Reports for the most recent 14 closed days + 1 OPEN shift today
        if is_today:
            open_dt = datetime.datetime.combine(bdate, datetime.time(10, 0), tzinfo=IST)
            sql_lines.append(
                f"INSERT INTO cash_shifts (id, tenant_id, outlet_id, opened_by_name, opening_cash_minor, cash_events, status, opened_at) "
                f"VALUES ({sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, 'Priya Nair', 200000, {sql_json([{'id': str(uuid.uuid4()), 'kind': 'OUT', 'amount_minor': 35000, 'reason': 'Fresh milk & coriander', 'created_at': int((open_dt + datetime.timedelta(hours=1)).timestamp())}])}, 'OPEN', {sql_ts(open_dt)});"
            )
            stats["shifts"] += 1
        elif 1 <= days_ago <= 14 and day_bill_nums:
            open_dt = datetime.datetime.combine(bdate, datetime.time(10, 0), tzinfo=IST)
            close_dt = datetime.datetime.combine(bdate, datetime.time(23, 15), tzinfo=IST)
            opening_float = 200000
            petty_out = rng.choice([0, 25000, 45000, 60000])
            events = []
            if petty_out > 0:
                events.append({"id": str(uuid.uuid4()), "kind": "OUT", "amount_minor": petty_out, "reason": "Local veggies & ice", "created_at": int((open_dt + datetime.timedelta(hours=3)).timestamp())})
            expected_cash = max(0, opening_float + day_cash_sales - petty_out)
            variance = rng.choice([0, 0, 0, 0, -2000, 1000, -5000])
            counted_cash = max(0, expected_cash + variance)

            sql_lines.append(
                f"INSERT INTO cash_shifts (id, tenant_id, outlet_id, opened_by_name, closed_by_name, opening_cash_minor, cash_events, expected_cash_minor, counted_cash_minor, variance_minor, status, opened_at, closed_at) "
                f"VALUES ({sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, 'Arjun Rao', 'Priya Nair', {opening_float}, {sql_json(events)}, {expected_cash}, {counted_cash}, {variance}, 'CLOSED', {sql_ts(open_dt)}, {sql_ts(close_dt)});"
            )
            stats["shifts"] += 1

            sql_lines.append(
                f"INSERT INTO day_end_reports (id, tenant_id, outlet_id, business_date, bill_count, bill_seq_min, bill_seq_max, grand_total_sum_minor, tax_total_minor, discount_total_minor, tender_breakdown, cash_denominations, expected_cash_minor, counted_cash_minor, variance_minor, closed_by_name, created_at) "
                f"VALUES ({sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet_id)}, {sql_str(bdate.isoformat())}::date, {len(day_bill_nums)}, {sql_str(day_bill_nums[0])}, {sql_str(day_bill_nums[-1])}, {day_gross}, {day_tax}, {day_disc}, {sql_json(day_tenders)}, {sql_json({'500': counted_cash // 50000})}, {expected_cash}, {counted_cash}, {variance}, 'Priya Nair', {sql_ts(close_dt)});"
            )
            stats["z_reports"] += 1


seed_outlet_history(outlet1_id, outlet1_code, "POS-IND-01", menu1, fp1, cafe_mode=False)
seed_outlet_history(outlet2_id, outlet2_code, "POS-KOR-01", menu2, fp2, cafe_mode=True)

# Record a few partial Khata repayments & update customer balances
for cid, bal in stats["credit_balance_by_cust"].items():
    paid_back = int(bal * 0.45) // 100 * 100
    remaining = bal - paid_back
    if paid_back > 0:
        pay_dt = now_ist - datetime.timedelta(days=rng.randint(1, 5))
        sql_lines.append(
            f"INSERT INTO customer_ledger_entries (id, tenant_id, outlet_id, customer_id, entry_type, amount_minor, notes, created_by_name, created_at) "
            f"VALUES ({sql_str(str(uuid.uuid4()))}, {sql_str(tenant_id)}, {sql_str(outlet1_id)}, {sql_str(cid)}, 'CREDIT_PAYMENT', {paid_back}, 'UPI Khata settlement', 'Priya Nair', {sql_ts(pay_dt)});"
        )
    sql_lines.append(
        f"UPDATE customers SET credit_balance_minor = {remaining} WHERE id = {sql_str(cid)};"
    )

sql_lines.append("COMMIT;")
run_psql("\n".join(sql_lines))

print("")
print("=====================================================================")
print("Clean database initialized & full client-demo restaurant seeded!")
print("---------------------------------------------------------------------")
print(f"  Owner Portal : {OWNER_EMAIL} / {OWNER_PASSWORD}  (ready, no wizard)")
print(f"  Outlet 1     : {BUSINESS_NAME} ({outlet1_code}) — 3 areas, 16 tables")
print(f"  Outlet 2     : {CAFE_NAME} ({outlet2_code}) — 1 area, 6 tables")
print(f"  Menu         : 9 flat categories, 23 items, inline variations & add-ons, combos")
print("  POS Staff    : manager1/manager123, biller1/biller123, captain1/captain123, chef1/chef123")
print(f"  Demo GSTIN   : {demo_gstin}")
print("---------------------------------------------------------------------")
print(f"  Orders       : {stats['orders']}  ({DAYS_HISTORY} days across both outlets)")
print(f"  Invoices     : {stats['invoices']}  (B2C + B2B, discounts, voids, cancels)")
print(f"  Payments     : {stats['payments']}  (UPI, Card, Cash, Credit + refunds)")
print(f"  KOTs         : {stats['kots']}")
print(f"  Cash Shifts  : {stats['shifts']}  (14 closed + 1 open per outlet)")
print(f"  Z-Reports    : {stats['z_reports']}")
print(f"  Audit Events : {stats['audit_logs']}")
print("  Customers    : 10 (incl. 3 B2B + Khata ledger), 6 reservations, 4 waitlist")
print("=====================================================================")
PYEOF

ELAPSED=$(( $(date +%s) - START_TS ))
echo ""
echo "Completed in ${ELAPSED}s."
docker compose ps
