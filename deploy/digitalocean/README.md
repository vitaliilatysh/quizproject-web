# DigitalOcean frontend deployment

The frontend runs on the existing `quiz-project-prod` Droplet using Compose.
Deploy the backend first: it creates the external `quizproject-<environment>`
network and the internal `quiz-api` endpoint. Caddy routes `/api/*` to that API,
serves nginx on the same origin and manages HTTPS once a domain is configured.

Follow the shared [server and GitHub setup guide](https://github.com/vitaliilatysh/quizproject/blob/master/docs/digitalocean-deployment.md).
Both repositories require the same environment variables and SSH secrets.
The backend's `prepare-env.py` creates both server-side `.env` files together.

The frontend workflow retains signed image digest verification, CI/Sonar/container
and E2E release gates, strict SSH host verification, health checks, and rollback
to the previous release. Runtime API configuration uses `location.origin`.
Every successful image delivery from `main` deploys to production automatically
after those gates pass; a manual dispatch remains for redeploys and rollbacks.

After the rollout the workflow checks `/healthz`, the page and the API through
`DO_PUBLIC_ORIGIN`. Production defaults to `https://quizyourself.org`; set the
environment variable to override it when the public origin changes. Staging
requires its own `DO_PUBLIC_ORIGIN`. If production was healthy before the deploy and is not about a
minute after it, the image that ran before is verified again, shipped as release
`<run>-<attempt>-rollback`, and the run stays red.

## Trusted HTTPS without a domain

Caddy 2.11+ supports Let's Encrypt certificates for the Droplet's public IPv4
address using the `shortlived` ACME profile. These certificates last 160 hours;
Caddy renews them automatically and keeps their state in its existing data volume.
No DNS registration or paid service is required.

1. Deploy the current frontend configuration using **Deploy to DigitalOcean**.
2. Run **Configure DigitalOcean HTTPS** from `main` with `mode=inspect` to verify
   the existing stack and Caddy version.
3. Run the same workflow with `mode=enable`. It sets `PUBLIC_ORIGIN` to
   `https://<DO_HOST>`, updates the edge's `SITE_ADDRESS` and `TLS_SERVER_NAME`,
   then recreates only API and Caddy with the existing image digests.
4. The workflow verifies the trusted certificate, public API and HTTP-to-HTTPS
   redirect. A failed certificate or external check restores the previous settings.

The operation uses the existing verified SSH key, protected `production`
environment and server-side deployment lock. Private environment backups remain
on the Droplet under `production/https-backups/<run>-<attempt>` with restricted
permissions; credentials, database volumes and certificate storage are preserved.

After switching from HTTP to HTTPS, readers sign in again because browser storage
belongs to the new origin. Frontend API requests continue to use `location.origin`.

## Serving the site on a domain

The same workflow moves the site from the IP to a domain such as `quizyourself.org`.
The apex domain becomes the only application origin; `www.<domain>` and the
Droplet IP answer with a permanent `308` redirect to it. The IP keeps its own
certificate as the no-SNI default, so old `https://<DO_HOST>` links still redirect
without a browser warning.

1. At the DNS provider, create `A` records for `@` and `www` pointing to `DO_HOST`.
   Do not add `AAAA` records unless the Droplet has IPv6 enabled.
2. Deploy the current frontend configuration using **Deploy to DigitalOcean**.
3. Run **Configure DigitalOcean HTTPS** with `mode=inspect` and `domain=<domain>`.
   The output must show `dns_points_to_droplet` as `true` for both names.
4. Run it with `mode=enable` and the same domain. It sets the backend's
   `PUBLIC_ORIGIN` (and so CORS) to `https://<domain>`, sets the edge's
   `SITE_ADDRESS`, `REDIRECT_ADDRESSES` and `CANONICAL_ORIGIN`, recreates only API
   and Caddy, then verifies the domain, the API and all three redirects. A failure
   restores the previous settings.

Enabling refuses to change anything while either DNS name does not resolve to the
Droplet. Running the workflow again without a domain returns to the IP origin.
As with the IP switch, readers sign in again once on the new origin.

## HTTP Strict Transport Security

Caddy adds `Strict-Transport-Security: max-age=31536000` to every HTTPS response,
including API responses and the `www`/IP redirects; plain HTTP responses never carry
it. After one visit a browser refuses plain HTTP for the domain for a year.

- No `includeSubDomains`: only the names this edge serves are pinned, so a future
  subdomain (a mail or status service, say) is not forced onto HTTPS.
- No `preload`: leaving the browser preload list takes months, so it is a separate,
  deliberate decision once the domain is settled.
- Browsers ignore HSTS for IP addresses, so the IP-only mode is unaffected.

With HSTS a broken certificate becomes a hard error that readers cannot click
through. Renewal monitoring matters more than before; to back out, deploy with a
`max-age=0` header first so returning browsers forget the policy.

## Browser error tracking (Sentry)

Off until a DSN is configured. To turn it on, add one line to
`/opt/quizproject/production/frontend/.env` on the Droplet and redeploy the
frontend (any merge to `main`, or **Deploy DigitalOcean** with
`workflow_dispatch`):

```
SENTRY_DSN=https://<key>@o<org>.ingest.<region>.sentry.io/<project>
```

`rollout.sh` checks its shape, appends it to that release's
`runtime-config.js`, and gives Caddy the ingest host and project id for the
`/monitoring` tunnel. The browser posts reports to `/monitoring` on the site's
own origin, so the Content-Security-Policy stays `connect-src 'self'`, and Caddy
forwards them only to that one project, without cookies or client addresses.
Remove the line and redeploy to turn it off. The SDK is a separate chunk that
is fetched only when a DSN is present.
