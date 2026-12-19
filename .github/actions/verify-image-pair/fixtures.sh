#!/usr/bin/env bash
set -euo pipefail
# Explicit local daemon: never use inherited remote Docker credentials.
unset DOCKER_HOST DOCKER_CONTEXT DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH
docker() { command docker --host=unix:///var/run/docker.sock "$@"; }
names=(pair-edge pair-web pair-api pair-redis pair-mysql)
case "${1:?start, logs or stop}" in
  stop)
    docker rm --force --volumes "${names[@]}" 2>/dev/null || true
    exit 0 ;;
  logs)
    for name in "${names[@]}"; do docker logs "$name" > "$RUNNER_TEMP/image-$name.log" 2>&1 || true; done
    exit 0 ;;
  start) ;;
  *) exit 1 ;;
esac
docker run --detach --name pair-mysql --publish 127.0.0.1:3306:3306 \
  --env MYSQL_DATABASE=tests_db --env MYSQL_ROOT_PASSWORD=e2e-root mysql:8.4
docker run --detach --name pair-redis --publish 127.0.0.1:6379:6379 redis:8.2.8-alpine
for attempt in {1..60}; do
  if docker exec pair-mysql mysql -uroot -pe2e-root tests_db -e 'SELECT 1' >/dev/null 2>&1 \
    && [[ "$(docker exec pair-redis redis-cli ping)" == PONG ]]; then break; fi
  [[ "$attempt" != 60 ]] || exit 1
  sleep 2
done
JWT_SECRET=$(openssl rand -base64 32 | tr -d '\n')
echo "::add-mask::$JWT_SECRET"
api=$PAIR_BACKEND
[[ -z "$PAIR_ARCHIVE_ID" ]] || api=quiz-api-pair:verified
docker run --detach --name pair-api --network host \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,size=64m --cap-drop ALL --security-opt no-new-privileges \
  --env 'DB_URL=jdbc:mysql://127.0.0.1:3306/tests_db?allowPublicKeyRetrieval=true&useSSL=false&serverTimezone=UTC' \
  --env DB_USERNAME=root --env DB_PASSWORD=e2e-root --env REDIS_HOST=127.0.0.1 \
  --env "JWT_SECRET=$JWT_SECRET" --env JWT_TTL=PT15S \
  --env CORS_ALLOWED_ORIGINS=http://127.0.0.1:4173 \
  --env API_RATE_LIMIT_REQUESTS=1000 --env LOGIN_RATE_LIMIT_REQUESTS=100 "$api"
docker run --detach --name pair-web --publish 127.0.0.1:4180:8080 "$PAIR_FRONTEND"
# Both browser and API share one origin, preserving the shipped connect-src
# 'self' CSP. The actual application container is unmodified.
cat > "$RUNNER_TEMP/image-pair-nginx.conf" <<'NGINX'
pid /tmp/nginx.pid;
error_log /dev/stderr warn;
events {}
http {
  client_body_temp_path /tmp/client_temp;
  proxy_temp_path /tmp/proxy_temp;
  server {
    listen 4173;
    location /api/ { proxy_pass http://127.0.0.1:8081; }
    location / { proxy_pass http://127.0.0.1:4180; }
  }
}
NGINX
docker run --detach --name pair-edge --network host \
  --mount "type=bind,source=$RUNNER_TEMP/image-pair-nginx.conf,target=/etc/nginx/nginx.conf,readonly" "$PAIR_FRONTEND"
for attempt in {1..60}; do
  if curl --silent --fail http://127.0.0.1:9081/actuator/health/readiness >/dev/null \
    && curl --silent --fail http://127.0.0.1:4173/ >/dev/null; then break; fi
  [[ "$attempt" != 60 ]] || exit 1
  sleep 2
done
admin=e2eadmin
password="$(openssl rand -hex 16)Aa1!"
echo "::add-mask::$password"
payload=$(jq -n --arg username "$admin" --arg password "$password" \
  '{username:$username,firstName:"Endtoend",lastName:"Admin",password:$password}')
curl --silent --show-error --fail -H 'Content-Type: application/json' -d "$payload" \
  http://127.0.0.1:4173/api/v1/auth/register >/dev/null
docker exec pair-mysql mysql -uroot -pe2e-root tests_db \
  -e "UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'admin') WHERE login = '$admin';"
printf 'E2E_ADMIN_USERNAME=%s\nE2E_ADMIN_PASSWORD=%s\n' "$admin" "$password" >> "$GITHUB_ENV"
