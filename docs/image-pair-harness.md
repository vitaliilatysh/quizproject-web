# Browser verification of production images

`.github/actions/verify-image-pair` runs the full Playwright suite against the
actual frontend and backend Docker images on an isolated Ubuntu Actions runner.
Backend delivery pins this action to a full commit SHA. No production credentials
or cross-repository write token are needed.

The frontend image is resolved to an immutable digest and verified with cosign
against its main-branch container publisher. Its OCI source label selects the
frontend test suite. Vite is disabled: a same-origin proxy serves the unmodified
frontend container and routes `/api/` to the candidate API, preserving the shipped
Content Security Policy. MySQL and Redis are disposable test containers.

After image verification, dependency/Chromium installation and fixture startup
run concurrently. Both must succeed before Playwright starts; a failure waits for
both processes to finish before the existing cleanup removes the containers.
Fixture output remains live so credential masking works during startup.

A backend candidate can be the checked release OCI archive: its index digest and
linux/amd64 source label are verified before importing that platform. The
publisher separately validates both release platforms. Alternatively a published
backend image must pass its own main-branch cosign signature check.

Evidence names bind backend digest, frontend digest, harness revision and run
attempt. Evidence is uploaded before browser execution so failed attempts identify
their pair; consumers must require the final successful workflow conclusion.
The backend release-candidate selector can provide a previously validated run;
reuse additionally requires a successful own-repository container workflow and
unexpired evidence for the exact pair, harness and current attempt. A changed
image or harness runs the browser suite again.

The `Published image-pair harness` workflow tests the action against both current
published images when the harness changes. Production deployment uses the actual
frontend digest read from the server, rather than assuming the `main` tag is live.
