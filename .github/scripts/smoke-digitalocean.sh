#!/usr/bin/env bash
set -euo pipefail
[[ "${CI:-}" == true && "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ ]]
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
temporary=$(mktemp -d)
export DEPLOY_ENV="ci-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT:-1}"
project="quizproject-$DEPLOY_ENV-frontend"
compose() {
  docker compose --project-name "$project" --env-file "$temporary/.env" \
    --file "$root/deploy/digitalocean/compose.yaml" "$@"
}
cleanup() {
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  docker rm --force "$project-api" >/dev/null 2>&1 || true
  docker network rm "quizproject-$DEPLOY_ENV" >/dev/null 2>&1 || true
  rm -rf -- "$temporary"
}
trap cleanup EXIT

printf 'SITE_ADDRESS=http://:80\nHTTP_PORT=18080\nHTTPS_PORT=18443\n' > "$temporary/.env"
docker network create "quizproject-$DEPLOY_ENV" >/dev/null
mkdir -p "$temporary/http/api/v1" "$temporary/http/actuator"
printf '[{"id":7,"title":"compose-routing"}]' > "$temporary/http/api/v1/quizzes"
printf 'management-must-not-be-public' > "$temporary/http/actuator/health"
docker run --detach --name "$project-api" --network "quizproject-$DEPLOY_ENV" \
  --network-alias quiz-api --volume "$temporary/http:/www:ro" \
  busybox:1.37.0 httpd -f -p 8081 -h /www >/dev/null
export APP_IMAGE=quizproject-web:test
compose up --detach --wait --wait-timeout 120
# Every HTTPS site block sets one-year HSTS, without includeSubDomains or preload,
# and only for requests that arrived over HTTPS.
hsts_check='
def assert_hsts(config, expected_sites):
    found = 0
    for server in config["apps"]["http"]["servers"].values():
        for route in server.get("routes", []):
            for sub in route.get("handle", [{}])[0].get("routes", []):
                for handler in sub.get("handle", []):
                    headers = handler.get("response", {}).get("set", {})
                    if "Strict-Transport-Security" in headers:
                        assert headers["Strict-Transport-Security"] == ["max-age=31536000"], headers
                        assert sub.get("match") == [{"protocol": "https"}], sub
                        found += 1
    assert found == expected_sites, (found, expected_sites)
'
# Adapt the real IP TLS configuration without contacting an ACME server.
compose exec -T -e SITE_ADDRESS=https://192.0.2.10 -e TLS_SERVER_NAME=192.0.2.10 \
  edge caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$temporary/ip-tls.json"
python3 - "$temporary/ip-tls.json" "$hsts_check" <<'PY'
import json,sys
config=json.load(open(sys.argv[1]))
exec(sys.argv[2])
# The IP site and the redirect block (which, without a domain, only serves the
# reserved placeholder over HTTP, so its HTTPS-only header never fires).
assert_hsts(config, 2)
tls=config['apps']['tls']['automation']['policies']
issuers=[issuer for policy in tls for issuer in policy.get('issuers',[])]
assert issuers and all(issuer['module']=='acme' and issuer['profile']=='shortlived' for issuer in issuers)
assert all(issuer['ca']=='https://acme-v02.api.letsencrypt.org/directory' for issuer in issuers)
servers=config['apps']['http']['servers'].values()
assert any(policy.get('default_sni')=='192.0.2.10' for server in servers for policy in server.get('tls_connection_policies',[]))
PY
# The domain layout keeps the IP as the no-SNI default and redirects www and the IP.
compose exec -T -e SITE_ADDRESS=quiz.example.org -e TLS_SERVER_NAME=192.0.2.10 \
  -e "REDIRECT_ADDRESSES=www.quiz.example.org, 192.0.2.10" -e CANONICAL_ORIGIN=https://quiz.example.org \
  edge caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$temporary/domain-tls.json"
python3 - "$temporary/domain-tls.json" "$hsts_check" <<'PY'
import json,sys
config=json.load(open(sys.argv[1]))
exec(sys.argv[2])
# The canonical domain and the www/IP redirect both pin HTTPS.
assert_hsts(config, 2)
routes=[route for server in config['apps']['http']['servers'].values() for route in server.get('routes',[])]
hosts={tuple(match['host']) for route in routes for match in route.get('match',[]) if 'host' in match}
assert ('quiz.example.org',) in hosts and ('www.quiz.example.org','192.0.2.10') in hosts
assert 'https://quiz.example.org{http.request.uri}' in json.dumps(routes)
assert '"status_code": 308' in json.dumps(routes)
PY
curl --fail --silent --show-error http://127.0.0.1:18080/healthz | grep -qx ok
if curl --fail --silent --show-error --head http://127.0.0.1:18080/ | grep -qi '^strict-transport-security:'; then
  echo 'HSTS must not be sent over plain HTTP.' >&2
  exit 1
fi
curl --fail --silent --show-error http://127.0.0.1:18080/api/v1/quizzes | grep -q compose-routing
curl --fail --silent --show-error http://127.0.0.1:18080/runtime-config.js | grep -q 'globalThis.location.origin'
curl --fail --silent --show-error http://127.0.0.1:18080/some-client-route | grep -q '<!doctype html>'
response=$(curl --fail --silent --show-error http://127.0.0.1:18080/actuator/health)
if [[ "$response" == *management-must-not-be-public* ]]; then
  echo 'Management was exposed by the public proxy.' >&2
  exit 1
fi
echo 'DigitalOcean frontend Compose routing, runtime configuration and management isolation passed.'
