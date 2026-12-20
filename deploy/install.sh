#!/usr/bin/env bash
# install.sh - provision the greenhouse edge on Raspberry Pi OS (Debian-based, systemd).
#
#   sudo ./deploy/install.sh [--http-host <lan-ipv4>] [--actuator-host <ipv4>] [--with-mock-actuator]
#
# What it does (idempotent: re-run after `git pull` to upgrade):
#   1. apt: ca-certificates, curl, gnupg, openssl, iproute2, caddy (NodeSource Node LTS)
#   2. pnpm via corepack
#   3. system user `greenhouse`, /etc/greenhouse/edge.env (0600, root)
#   4. SQLite state directory and DB_PATH default
#   5. builds edge, Sprout and the classic dashboard as the invoking user
#   6. stages a runtime tree under /opt/greenhouse (edge/dist, migrations, prod deps)
#   7. runs migrations, installs systemd units + journald drop-in, enables and starts the service
#
# Secrets are written only to /etc/greenhouse/edge.env (root, 0600). They are never echoed.
# Does NOT touch firewall rules (examples are printed) and does NOT change the timezone.
set -euo pipefail
umask 022

readonly APP_USER=greenhouse
readonly APP_ROOT=/opt/greenhouse
readonly CONF_DIR=/etc/greenhouse
readonly ENV_FILE=/etc/greenhouse/edge.env
readonly SERVICE=greenhouse-edge
readonly MOCK_SERVICE=greenhouse-mock-actuator
readonly NODE_MAJOR="${NODE_MAJOR:-24}"
readonly LOCK_FILE=/run/greenhouse-install.lock

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"
readonly SCRIPT_DIR REPO_ROOT

HTTP_HOST_ARG=""
ACTUATOR_HOST_ARG=""
WITH_MOCK=0
BUILD_USER="${SUDO_USER:-root}"

log() { printf '[install] %s\n' "$*"; }
warn() { printf '[install] WARNING: %s\n' "$*" >&2; }
die() { printf '[install] ERROR: %s\n' "$*" >&2; exit 1; }
on_error() { printf '[install] ERROR: failed at line %s (see output above). Re-running is safe.\n' "$1" >&2; }
trap 'on_error $LINENO' ERR

usage() {
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
}

# ───────────── argument handling ─────────────

while [[ $# -gt 0 ]]; do
  case "$1" in
    --http-host) HTTP_HOST_ARG="${2:-}"; shift 2 ;;
    --http-host=*) HTTP_HOST_ARG="${1#*=}"; shift ;;
    --actuator-host) ACTUATOR_HOST_ARG="${2:-}"; shift 2 ;;
    --actuator-host=*) ACTUATOR_HOST_ARG="${1#*=}"; shift ;;
    --with-mock-actuator) WITH_MOCK=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
done

is_ipv4() {
  local ip="$1" o
  [[ "$ip" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || return 1
  for o in "${BASH_REMATCH[@]:1}"; do
    (( 10#$o <= 255 )) || return 1
  done
  return 0
}

if [[ -n "$HTTP_HOST_ARG" ]]; then
  is_ipv4 "$HTTP_HOST_ARG" || die "--http-host must be the Pi's LAN IPv4 address"
  [[ "$HTTP_HOST_ARG" != 0.* && "$HTTP_HOST_ARG" != 127.* ]] || die "--http-host must be a non-loopback LAN IPv4 address"
fi
if [[ -n "$ACTUATOR_HOST_ARG" ]]; then
  is_ipv4 "$ACTUATOR_HOST_ARG" || die "--actuator-host must be an IPv4 address"
fi

# ───────────── preflight ─────────────

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  die "must run as root: sudo $0 $*"
fi
command -v apt-get >/dev/null 2>&1 || die "apt-get not found; this script targets Raspberry Pi OS / Debian"
command -v systemctl >/dev/null 2>&1 || die "systemd is required"
if [[ "$BUILD_USER" != "root" ]] && ! id "$BUILD_USER" >/dev/null 2>&1; then
  die "SUDO_USER '$BUILD_USER' does not exist"
fi
case "$(uname -m)" in
  aarch64|arm64) ;;
  *) warn "architecture $(uname -m): tuned for Raspberry Pi 4 (arm64); continuing" ;;
esac

# Serialise concurrent runs.
mkdir -p "$(dirname "$LOCK_FILE")"
exec 9>"$LOCK_FILE"
flock -n 9 || die "another install.sh run is in progress"

# Commands run as the invoking user (so the repo's node_modules/dist stay user-owned).
run_as_build() {
  if [[ "$BUILD_USER" == "root" ]]; then
    env COREPACK_ENABLE_DOWNLOAD_PROMPT=0 "$@"
  else
    local home
    home="$(getent passwd "$BUILD_USER" | cut -d: -f6)"
    runuser -u "$BUILD_USER" -- env HOME="$home" COREPACK_ENABLE_DOWNLOAD_PROMPT=0 PATH="$PATH" "$@"
  fi
}

# ───────────── env file helpers (values are plain KEY=value, no spaces) ─────────────

env_get() {
  [[ -f "$ENV_FILE" ]] || return 0
  grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2- || true
}

# Replace KEY=value (or append). Writes via a temp file in the same dir, keeping 0600 root:root.
env_set() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp "$CONF_DIR/.edge.env.XXXXXX")"
  {
    if [[ -f "$ENV_FILE" ]]; then grep -v "^${key}=" "$ENV_FILE" || true; fi
    printf '%s=%s\n' "$key" "$value"
  } >"$tmp"
  chown root:root "$tmp"
  chmod 0600 "$tmp"
  mv -f "$tmp" "$ENV_FILE"
}

# Adds KEY=default only when missing, so operator edits survive re-runs.
env_default() {
  if ! grep -q "^$1=" "$ENV_FILE" 2>/dev/null; then env_set "$1" "$2"; fi
}

detect_lan_ip() {
  local ip=""
  ip="$(ip -4 -o route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n1 || true)"
  if [[ -z "$ip" ]]; then
    ip="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9]+\.' | grep -v '^127\.' | head -n1 || true)"
  fi
  if [[ -n "$ip" ]] && is_ipv4 "$ip" && [[ "$ip" != "127."* ]]; then printf '%s' "$ip"; fi
}

# ───────────── 1. apt base packages ─────────────

log "step 1/7: apt packages"
export DEBIAN_FRONTEND=noninteractive
caddy_preinstalled=0
if dpkg-query -W -f='${Status}' caddy 2>/dev/null | grep -q 'install ok installed'; then caddy_preinstalled=1; fi
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg openssl iproute2 util-linux caddy
# Debian may start its stock service on package installation. Only disable it when
# this run installed it; an existing operator-managed Caddy service is untouched.
if (( ! caddy_preinstalled )); then systemctl disable --now caddy >/dev/null; fi

# ───────────── 2. Node LTS (NodeSource) and pnpm (corepack) ─────────────

current_node_major() {
  command -v node >/dev/null 2>&1 && node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

log "step 2/7: Node.js ${NODE_MAJOR}.x LTS via NodeSource"
if [[ "$(current_node_major)" == "$NODE_MAJOR" ]]; then
  log "node $(node -v) already installed"
else
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --batch --yes --dearmor -o /etc/apt/keyrings/nodesource.gpg
  printf 'deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_%s.x nodistro main\n' \
    "$NODE_MAJOR" >/etc/apt/sources.list.d/nodesource.list
  apt-get update -qq
  apt-get install -y -qq nodejs
  [[ "$(current_node_major)" == "$NODE_MAJOR" ]] || die "node major is $(current_node_major), expected $NODE_MAJOR"
fi
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || (major === 22 && minor < 13)) process.exit(1)' || die "Node.js 22.13 or newer is required"
command -v npm >/dev/null 2>&1 || die "npm is required to build the Sprout frontend"
log "node $(node -v), npm $(npm -v)"

log "pnpm via corepack"
corepack enable pnpm
command -v pnpm >/dev/null 2>&1 || die "pnpm shim not on PATH after corepack enable"

# ───────────── 3. user, directories, env file ─────────────

log "step 3/7: user, directories, env file"
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --no-create-home --home-dir /var/lib/greenhouse-edge --shell /usr/sbin/nologin "$APP_USER"
fi
install -d -m 0755 "$APP_ROOT" "$APP_ROOT/edge"
install -d -m 0750 -o root -g root "$CONF_DIR"

[[ -f "$ENV_FILE" ]] || { : >"$ENV_FILE"; chown root:root "$ENV_FILE"; chmod 0600 "$ENV_FILE"; }

# Keys that must exist. Values here are safe defaults; operator edits are kept.
env_default NODE_ENV production
env_default LOG_LEVEL info
env_default HTTP_PORT 8080
# Migrate the old installer default; retain operator-supplied paths.
if [[ "$(env_get DASHBOARD_DIR)" == "$APP_ROOT/dashboard/dist" ]]; then
  env_set DASHBOARD_DIR "$APP_ROOT/edge/dist/dashboard"
else
  env_default DASHBOARD_DIR "$APP_ROOT/edge/dist/dashboard"
fi
env_default COAP_HOST "::"
env_default COAP_PORT 5683
env_default ACTUATOR_PORT 5684
env_default ACTUATOR_TIMEOUT_MS 3000
env_default DB_BUFFER_MAX 5000
env_default SOIL_DRY_RAW 3000
env_default SOIL_WET_RAW 1200
env_default RULES_TICK_MS 1000
env_default RETENTION_DAYS 90
env_default CLOUD_ENABLED false

# --http-host selects the HTTPS address, not the edge listener. Preserve a prior LAN
# listener on upgrade until the reverse proxy configuration has been validated.
lan_ip="$HTTP_HOST_ARG"
if [[ -z "$lan_ip" ]]; then
  prior_origin="$(env_get PUBLIC_ORIGIN)"
  prior_host="$(env_get HTTP_HOST)"
  if [[ "$prior_origin" =~ ^https://([0-9.]+)$ ]]; then
    prior_host="${BASH_REMATCH[1]}"
  fi
  if is_ipv4 "$prior_host" && [[ "$prior_host" != 0.* && "$prior_host" != 127.* ]]; then
    lan_ip="$prior_host"
  else
    lan_ip="$(detect_lan_ip)"
  fi
fi
[[ -n "$lan_ip" ]] || die "could not detect a LAN IPv4 address; re-run with --http-host <ip>"
if ! ip -o -4 addr show | awk -v selected="$lan_ip" '
  { split($4, address, "/"); if (address[1] == selected) found = 1 }
  END { exit !found }
'; then
  die "HTTPS address is not assigned to this Pi; re-run with --http-host <ip>"
fi

# ACTUATOR_HOST: loopback is the default and points at nothing real unless a mock/adapter listens there.
if [[ -n "$ACTUATOR_HOST_ARG" ]]; then
  env_set ACTUATOR_HOST "$ACTUATOR_HOST_ARG"
else
  env_default ACTUATOR_HOST 127.0.0.1
fi
if [[ "$(env_get ACTUATOR_HOST)" == "127.0.0.1" && $WITH_MOCK -eq 0 ]]; then
  warn "ACTUATOR_HOST is 127.0.0.1 and the mock actuator is not enabled: pump commands will fail (fail-safe). Set --actuator-host once the real pump driver is up."
fi

# ───────────── 4. SQLite state directory ─────────────

log "step 4/7: SQLite state directory"
env_default DB_PATH /var/lib/greenhouse-edge/greenhouse.sqlite
install -d -m 0750 -o "$APP_USER" -g "$APP_USER" /var/lib/greenhouse-edge

# ───────────── 5. build (as the invoking user, inside the checkout) ─────────────

log "step 5/7: build edge, Sprout and the classic dashboard"
# Keep each Vite/React toolchain with its own lockfile. Only dist is staged.
run_as_build npm --prefix "$REPO_ROOT/frontend" ci --include=dev --no-audit --no-fund
# Run in the package directory so Corepack reads the pinned pnpm version.
(
  cd "$REPO_ROOT/edge"
  run_as_build pnpm install --frozen-lockfile
  run_as_build pnpm build
)
for entry in main.js dashboard/index.html dashboard/classic/index.html; do
  [[ -s "$REPO_ROOT/edge/dist/$entry" ]] || die "missing or empty build output: dist/$entry"
done

# Separate Caddy unit and configuration: do not change the distribution's Caddyfile
# or service. Check the proxy before stopping the existing edge service.
install -d -m 0755 /etc/greenhouse-caddy
install -d -m 0750 -o caddy -g caddy /var/lib/greenhouse-caddy
# Refuse a port conflict before migrating an existing LAN listener to loopback.
if ! systemctl is-active --quiet greenhouse-caddy && [[ -n "$(ss -H -ltn 'sport = :443')" ]]; then
  die "TCP port 443 is already in use; free it before enabling greenhouse-caddy"
fi
http_port="$(env_get HTTP_PORT)"
[[ "$http_port" =~ ^[0-9]+$ ]] && (( http_port >= 1 && http_port <= 65535 )) || die "invalid HTTP_PORT"
cat > /etc/greenhouse-caddy/Caddyfile <<EOF
{
  admin off
  auto_https disable_redirects
  skip_install_trust
}
https://${lan_ip} {
  bind ${lan_ip}
  tls internal
  reverse_proxy 127.0.0.1:${http_port}
}
EOF
runuser -u caddy -- env XDG_DATA_HOME=/var/lib/greenhouse-caddy XDG_CONFIG_HOME=/var/lib/greenhouse-caddy \
  caddy validate --config /etc/greenhouse-caddy/Caddyfile --adapter caddyfile >/dev/null
cat > /etc/systemd/system/greenhouse-caddy.service <<'EOF'
[Unit]
Description=Greenhouse HTTPS reverse proxy
After=network-online.target greenhouse-edge.service
Wants=network-online.target

[Service]
User=caddy
Group=caddy
Environment=XDG_DATA_HOME=/var/lib/greenhouse-caddy
Environment=XDG_CONFIG_HOME=/var/lib/greenhouse-caddy
ExecStart=/usr/bin/caddy run --config /etc/greenhouse-caddy/Caddyfile --adapter caddyfile
Restart=on-failure
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF
# ───────────── 6. stage runtime tree ─────────────

log "step 6/7: stage runtime under $APP_ROOT"
# Stop first: a graceful stop turns the pump OFF before files are swapped.
if systemctl is-active --quiet "$SERVICE"; then
  log "stopping $SERVICE for the file swap (pump OFF is sent on the way down)"
  systemctl stop "$SERVICE"
fi

rm -rf "$APP_ROOT/edge/dist"
cp -R "$REPO_ROOT/edge/dist" "$APP_ROOT/edge/dist"
install -m 0644 "$REPO_ROOT/edge/package.json" "$APP_ROOT/edge/package.json"
install -m 0644 "$REPO_ROOT/edge/pnpm-lock.yaml" "$APP_ROOT/edge/pnpm-lock.yaml"

# Production dependencies only, installed into the runtime tree (root-owned, read-only to the app).
(
  cd "$APP_ROOT/edge"
  pnpm install --prod --frozen-lockfile
)

chown -R root:root "$APP_ROOT"
find "$APP_ROOT" -type d -exec chmod 0755 {} +
find "$APP_ROOT" -type f -exec chmod 0644 {} +

# ───────────── 7. migrations, units, journald, start ─────────────

log "step 7/7: migrations, units, start"
(
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  cd "$APP_ROOT/edge"
  if [[ -n "${DATABASE_URL:-}" && ! -e "$DB_PATH" ]]; then
    log "importing legacy PostgreSQL database into SQLite"
    runuser -u "$APP_USER" --preserve-environment -- node dist/infrastructure/database/import-postgres.js
  fi
  runuser -u "$APP_USER" --preserve-environment -- node dist/infrastructure/database/migrate.js
)

env_set PUBLIC_ORIGIN "https://${lan_ip}"
env_set HTTP_HOST 127.0.0.1

install -m 0644 "$SCRIPT_DIR/greenhouse-edge.service" "/etc/systemd/system/$SERVICE.service"
install -m 0644 "$SCRIPT_DIR/greenhouse-mock-actuator.service" "/etc/systemd/system/$MOCK_SERVICE.service"
install -d -m 0755 /etc/systemd/journald.conf.d
install -m 0644 "$SCRIPT_DIR/journald-greenhouse.conf" /etc/systemd/journald.conf.d/greenhouse.conf
systemctl restart systemd-journald
systemd-analyze verify "/etc/systemd/system/$SERVICE.service" 2>&1 || warn "systemd-analyze reported issues with $SERVICE.service"
systemctl daemon-reload

if (( WITH_MOCK )); then
  warn "mock actuator enabled. It is a FAKE pump: it reports ON without moving water. Never use it with a real pump."
  systemctl enable "$MOCK_SERVICE" >/dev/null
  systemctl restart "$MOCK_SERVICE"
fi

systemctl enable "$SERVICE" >/dev/null
systemctl restart "$SERVICE"
systemctl enable greenhouse-caddy >/dev/null
systemctl restart greenhouse-caddy

ca_cert=/var/lib/greenhouse-caddy/caddy/pki/authorities/local/root.crt
healthy=0
for _ in $(seq 1 20); do
  if curl -fsS --max-time 2 --cacert "$ca_cert" \
    "https://${lan_ip}/healthz" >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 1
done
if (( healthy )); then
  log "service healthy at https://${lan_ip}/healthz"
else
  warn "health check did not pass within 20 s. Inspect: journalctl -u $SERVICE -n 100 -o cat"
  exit 1
fi

if [[ "$(env_get DASHBOARD_DIR)" == "$APP_ROOT/edge/dist/dashboard" ]]; then
  for page in / /classic/; do
    curl -fsS --max-time 5 --cacert "$ca_cert" "https://${lan_ip}${page}" \
      | cmp -s - "$APP_ROOT/edge/dist/dashboard${page}index.html" \
      || die "HTTPS did not serve the installed dashboard at $page"
  done
  log "verified Sprout at https://${lan_ip}/ and classic at https://${lan_ip}/classic/"
else
  warn "custom DASHBOARD_DIR preserved. Set DASHBOARD_DIR=$APP_ROOT/edge/dist/dashboard to serve Sprout and classic."
fi

# ───────────── summary (no secrets) ─────────────

sensor_target="Run sudo ot-ctl ipaddr mleid on the Pi once Thread is attached"
if command -v ot-ctl >/dev/null 2>&1; then
  mleid="$(timeout 5 ot-ctl ipaddr mleid 2>/dev/null | tr -d '\r' | awk '/^[[:xdigit:]:]+$/ && /:/ {print; exit}' || true)"
  if [[ -n "$mleid" ]]; then
    sensor_target="CONFIG_REPORT_DEST_ADDR=\"$mleid\""
  fi
fi

tz="$(timedatectl show -p Timezone --value 2>/dev/null || true)"
cat <<EOF

[install] done.
  env file        : $ENV_FILE  (root, 0600; may contain legacy DATABASE_URL)
  SQLite file     : $(env_get DB_PATH)
  API / dashboard : https://${lan_ip}/
  CA certificate  : /var/lib/greenhouse-caddy/caddy/pki/authorities/local/root.crt
  create admin    : sudo sh -c 'set -a; . /etc/greenhouse/edge.env; cd /opt/greenhouse/edge; runuser -u greenhouse --preserve-environment -- node dist/infrastructure/database/manage-users.js bootstrap'
  CoAP ingest     : UDP $(env_get COAP_PORT) on [$(env_get COAP_HOST)] (sensor nodes use the Pi's Thread address)
  Sensor firmware : $sensor_target
                    CONFIG_REPORT_DEST_PORT=$(env_get COAP_PORT)
  timezone        : ${tz:-unknown} (daily irrigation cap uses this LOCAL day; check: timedatectl)
                    change: sudo timedatectl set-timezone <Area/City>, then: sudo systemctl restart $SERVICE

Firewall (examples, NOT applied; adjust interface names and LAN CIDR):
  sudo ufw allow from 192.168.1.0/24 to any port 443 proto tcp   # dashboard/API, LAN only
  sudo ufw allow in on wpan0 to any port $(env_get COAP_PORT) proto udp           # sensor CoAP, Thread side only
  sudo ufw default deny incoming   # only if you have checked SSH access first

Next: calibrate soil (docs/README.md, "Calibration"), then set ACTUATOR_HOST if a real pump driver is in place.
EOF
