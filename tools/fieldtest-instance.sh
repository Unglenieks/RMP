#!/usr/bin/env bash
# Disposable RMP instance for the crew-chief field test (agent/FIELD-TEST.md). Runs ON VM 453.
#   tools/fieldtest-instance.sh up IMAGE [PORT]   fresh, empty instance on 127.0.0.1:PORT (default 18790);
#                                                 prints the admin password file (0600, on VM 453)
#   tools/fieldtest-instance.sh clone SRC_PORT PORT [IMAGE]  copy of a field-test instance's data (Panel review
#                                                 instances start from the tester's finished plan); same logins
#   tools/fieldtest-instance.sh down [PORT]       remove the container, its volumes and password files
# Same settings as production (deploy/compose.yaml) except the URL: no TLS, no proxy, plain cookies.
# Reach it from Shipyard with: ssh -fN -L PORT:127.0.0.1:PORT rmp
set -euo pipefail
cmd=${1:?up IMAGE [PORT] | clone SRC_PORT PORT [IMAGE] | down [PORT]}
case $cmd in
  up) img=${2:?image}; port=${3:-18790} ;;
  clone) src=rmp-fieldtest-${2:?source port}; port=${3:?port}; img=${4:-$(docker inspect -f '{{.Config.Image}}' "$src")} ;;
  *) port=${2:-18790} ;;
esac
name=rmp-fieldtest-$port; d=/tmp/$name
case $cmd in
up)
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$name-data" "$name-up" >/dev/null 2>&1 || true
  rm -rf "$d"; mkdir -m 700 "$d"
  python3 -c 'import secrets;print(secrets.token_urlsafe(18)+"Aa1!")' > "$d/admin-pw"
  docker run -d --name "$name" --restart no -p "127.0.0.1:$port:3000" \
    -e NODE_ENV=production -e TZ=America/Detroit -e COOKIE_SECURE=false -e DEFAULT_LANGUAGE=en \
    -e APP_URL="http://127.0.0.1:$port" -e ALLOWED_ORIGINS="http://127.0.0.1:$port" \
    -e TREK_PLUGINS_ENABLED=false -e TREK_API_DOCS_ENABLED=false -e TREK_SERVICES=off -e FLIGHT_LIVE_ENABLED=false \
    -e ENCRYPTION_KEY="$(openssl rand -hex 32)" -e ADMIN_EMAIL=rmp-agent@fieldtest.local \
    -e ADMIN_PASSWORD="$(cat "$d/admin-pw")" \
    -v "$name-data:/app/data" -v "$name-up:/app/uploads" "$img" >/dev/null
  for _ in $(seq 90); do curl -sf "http://127.0.0.1:$port/api/health/ready" >/dev/null && break; sleep 2; done
  curl -sf "http://127.0.0.1:$port/api/health/ready" >/dev/null || { docker logs --tail 30 "$name"; exit 1; }
  # First login must change the password; then RMP's place categories, as production has them.
  python3 -c 'import secrets;print(secrets.token_urlsafe(18)+"Aa1!")' > "$d/pw-new"
  export RMP_URL="http://127.0.0.1:$port" RMP_EMAIL=rmp-agent@fieldtest.local RMP_PASSWORD_FILE="$d/admin-pw" RMP_SESSION_DIR="$d/sess"
  cli="python3 $(dirname "$(readlink -f "$0")")/rmp.py"
  $cli set-password --new-file "$d/pw-new" >/dev/null; mv "$d/pw-new" "$d/admin-pw"; rm -rf "$d/sess"
  $cli bootstrap --prune-categories >/dev/null; rm -rf "$d/sess"
  echo "url http://127.0.0.1:$port admin rmp-agent@fieldtest.local pw $d/admin-pw image $img"
  ;;
clone)
  key=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$src" | sed -n 's/^ENCRYPTION_KEY=//p')
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$name-data" "$name-up" >/dev/null 2>&1 || true
  rm -rf "$d"; mkdir -m 700 "$d"; cp -p "/tmp/$src/admin-pw" "$d/admin-pw"
  docker stop "$src" >/dev/null   # consistent SQLite copy
  for v in data up; do
    docker volume create "$name-$v" >/dev/null
    docker run --rm --user 0 --entrypoint sh -v "$src-$v:/from:ro" -v "$name-$v:/to" "$img" -c 'cp -a /from/. /to/'
  done
  docker start "$src" >/dev/null
  docker run -d --name "$name" --restart no -p "127.0.0.1:$port:3000" \
    -e NODE_ENV=production -e TZ=America/Detroit -e COOKIE_SECURE=false -e DEFAULT_LANGUAGE=en \
    -e APP_URL="http://127.0.0.1:$port" -e ALLOWED_ORIGINS="http://127.0.0.1:$port" \
    -e TREK_PLUGINS_ENABLED=false -e TREK_API_DOCS_ENABLED=false -e TREK_SERVICES=off -e FLIGHT_LIVE_ENABLED=false \
    -e ENCRYPTION_KEY="$key" -v "$name-data:/app/data" -v "$name-up:/app/uploads" "$img" >/dev/null
  for _ in $(seq 90); do curl -sf "http://127.0.0.1:$port/api/health/ready" >/dev/null && break; sleep 2; done
  curl -sf "http://127.0.0.1:$port/api/health/ready" >/dev/null || { docker logs --tail 30 "$name"; exit 1; }
  echo "url http://127.0.0.1:$port (copy of $src) image $img"
  ;;
down)
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$name-data" "$name-up" >/dev/null 2>&1 || true
  rm -rf "$d"; echo "removed $name"
  ;;
*) echo "unknown command $cmd" >&2; exit 2 ;;
esac
