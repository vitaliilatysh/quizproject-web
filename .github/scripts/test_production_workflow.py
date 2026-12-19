"""Keep the production policy wired before any Droplet mutation."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]


class ProductionWorkflowTest(unittest.TestCase):
    def test_production_gate_checks_signed_image_and_manifests_before_apply(self):
        workflow = (ROOT / ".github/workflows/deploy-digitalocean.yml").read_text(encoding="utf-8")
        steps = workflow.split("      - name: ")
        gate = next(step for step in steps if step.startswith("Require successful checks before production\n"))
        self.assertIn("if: env.DEPLOY_ENV == 'production'", gate)
        self.assertIn("GH_TOKEN: ${{ github.token }}", gate)
        self.assertIn("org.opencontainers.image.revision", gate)
        self.assertIn('"${DIGEST_REF}"', gate)
        self.assertIn("--repo \"${GITHUB_REPOSITORY}\" --branch main", gate)
        self.assertIn('--sha "${IMAGE_SHA}" --sha "${DEPLOY_SHA}"', gate)
        self.assertEqual(["ci.yml","sonarqube.yml","container.yml","e2e.yml"], re.findall(r"--workflow (\S+)", gate))
        self.assertIn("      actions: write\n", workflow)
        self.assertLess(workflow.index("Verify the image signature"), workflow.index(gate))
        self.assertLess(workflow.index(gate), workflow.index("Deploy the verified image over SSH"))

    def test_automatic_trigger_keeps_its_trust_boundary(self):
        workflow = (ROOT / ".github/workflows/deploy-digitalocean.yml").read_text(encoding="utf-8")
        self.assertIn("github.event.workflow_run.conclusion == 'success'", workflow)
        self.assertIn("github.event.workflow_run.event == 'push'", workflow)
        self.assertIn("github.event.workflow_run.event == 'workflow_dispatch'", workflow)
        self.assertNotIn("github.event.workflow_run.event == 'pull_request'", workflow)
        self.assertIn("github.event.workflow_run.head_repository.full_name == github.repository", workflow)
        self.assertIn("branches: [main]", workflow)

    def test_automatic_deploys_go_to_production_through_the_gate(self):
        workflow = (ROOT / ".github/workflows/deploy-digitalocean.yml").read_text(encoding="utf-8")
        self.assertNotIn("DO_STAGING_ENABLED", workflow)
        self.assertNotIn("|| 'staging'", workflow)
        self.assertEqual(3, workflow.count("github.event.inputs.environment || 'production'"))
        steps = workflow.split("      - name: ")
        gate = next(step for step in steps if step.startswith("Require successful checks before production\n"))
        self.assertIn("--wait-seconds 1500", gate)
        timeout = max(int(m) for m in re.findall(r"^ {4}timeout-minutes: (\d+)$", workflow, re.MULTILINE))
        self.assertGreater(timeout * 60, 1500)

    def test_only_eligible_runs_join_the_deploy_queue(self):
        workflow = (ROOT / ".github/workflows/deploy-digitalocean.yml").read_text(encoding="utf-8")
        self.assertNotIn("\nconcurrency:", workflow)
        job = workflow[workflow.index("\njobs:"):]
        self.assertLess(job.index("    if: >-"), job.index("    concurrency:\n      group: digitalocean-"))
        deploy = job[job.index("\n  deploy:\n"):]
        self.assertIn("    needs: eligibility\n    if: needs.eligibility.outputs.deploy == 'true'\n", deploy)
        self.assertIn("    concurrency:\n", deploy)
        eligibility = job[:job.index("\n  deploy:\n")]
        self.assertNotIn("    concurrency:", eligibility)
        self.assertIn('commits/main" --jq .sha', eligibility)
        self.assertIn('echo "deploy=false"', eligibility)
        self.assertIn("      cancel-in-progress: false\n", job)

    def test_deploy_checks_out_only_the_commit_eligibility_vouched_for(self):
        workflow = (ROOT / ".github/workflows/deploy-digitalocean.yml").read_text(encoding="utf-8")
        self.assertIn("permissions: {}\n", workflow)
        deploy = workflow[workflow.index("\n  deploy:\n"):]
        self.assertIn("DEPLOY_SHA: ${{ needs.eligibility.outputs.sha }}", deploy)
        checkout = next(step for step in deploy.split("      - name: ")
                        if step.startswith("Check out the commit being deployed\n"))
        self.assertNotIn("ref:", checkout)
        confirm = next(step for step in deploy.split("      - name: ")
                       if step.startswith("Confirm the checkout is the commit being deployed\n"))
        self.assertIn('"${CHECKED_OUT}" != "${DEPLOY_SHA}"', confirm)
        self.assertIn("exit 1", confirm)
        self.assertNotIn("workflow_run.head_sha", deploy)

    def test_automatic_deploys_never_roll_back_to_a_superseded_commit(self):
        workflow = (ROOT / ".github/workflows/deploy-digitalocean.yml").read_text(encoding="utf-8")
        steps = workflow.split("      - name: ")
        guard = next(step for step in steps if step.startswith("Skip automatic deploys of superseded commits\n"))
        deploy = next(step for step in steps if step.startswith("Deploy the verified image over SSH\n"))
        self.assertIn("if: github.event_name == 'workflow_run'", guard)
        self.assertIn('commits/main" --jq .sha', guard)
        self.assertIn('"${HEAD_SHA}" != "${DEPLOY_SHA}"', guard)
        self.assertIn('SUPERSEDED_BY=${HEAD_SHA}', guard)
        self.assertIn("if: env.SUPERSEDED_BY == ''", deploy)
        self.assertLess(workflow.index("Require successful checks before production"), workflow.index(guard))
        self.assertLess(workflow.index(guard), workflow.index(deploy))

    def test_published_images_include_the_revision_required_by_the_gate(self):
        workflow = (ROOT / ".github/workflows/container.yml").read_text(encoding="utf-8")
        publish = next(step for step in workflow.split("      - name: ")
                       if step.startswith("Build and publish multi-platform image\n"))
        self.assertIn("          labels: |\n            org.opencontainers.image.revision=${{ github.sha }}\n", publish)

    def test_container_ci_checks_the_actual_image_revision_label(self):
        workflow = (ROOT / ".github/workflows/container.yml").read_text(encoding="utf-8")
        steps = workflow.split("      - name: ")
        build = next(step for step in steps if step.startswith("Build test image\n"))
        check = next(step for step in steps if step.startswith("Verify the image source revision\n"))
        self.assertIn('--label "org.opencontainers.image.revision=${GITHUB_SHA}"', build)
        self.assertIn('docker inspect --format', check)
        self.assertIn('org.opencontainers.image.revision', check)
        self.assertIn('quizproject-web:test', check)
        self.assertIn('test "${IMAGE_SHA}" = "${GITHUB_SHA}"', check)
        self.assertLess(workflow.index(build), workflow.index(check))
        self.assertLess(workflow.index(check), workflow.index("Run container smoke test"))

    def test_a_rollout_that_breaks_a_healthy_production_is_rolled_back(self):
        workflow = (ROOT / ".github/workflows/deploy-digitalocean.yml").read_text(encoding="utf-8")
        steps = {step.split("\n", 1)[0]: step for step in workflow.split("      - name: ")}
        record = steps["Record the release to fall back to"]
        ship = steps["Deploy the verified image over SSH"]
        check = steps["Check production through the public origin"]
        rollback = steps["Roll back to the previous image when the rollout broke production"]
        order = [workflow.index("      - name: " + name) for name in (
            "Skip automatic deploys of superseded commits", "Record the release to fall back to",
            "Deploy the verified image over SSH", "Check production through the public origin",
            "Roll back to the previous image when the rollout broke production", "Summarise")]
        self.assertEqual(order, sorted(order))
        # The fallback and baseline are taken before anything changes on the host.
        self.assertIn("if: env.SUPERSEDED_BY == ''", record)
        self.assertIn("ship.sh --current-image frontend", record)
        self.assertIn("--attempts 3", record)
        self.assertIn('echo "BASELINE=${BASELINE}"', record)
        self.assertIn("vars.DO_PUBLIC_ORIGIN", record)
        # Only a production that was healthy before the rollout is judged by it.
        self.assertIn("if: env.SUPERSEDED_BY == '' && env.BASELINE == 'healthy'", check)
        self.assertIn("--component frontend", check)
        self.assertIn("if: env.ROLLOUT_HEALTH == 'unhealthy'", rollback)
        # The earlier image is verified again and shipped as a release of its own.
        self.assertIn('"${PREVIOUS_REF}" == "${DIGEST_REF}"', rollback)
        self.assertIn("vitaliilatysh/quizproject-web/\\.github/workflows/container\\.yml@refs/heads/main", rollback)
        self.assertLess(rollback.index("cosign verify"), rollback.index("ship.sh"))
        self.assertIn('-rollback"', rollback)
        self.assertNotIn("-rollback", ship)
        # A rolled-back release still fails the run.
        self.assertTrue(rollback.rstrip().endswith("exit 1"))
        self.assertIn("ROLLED_BACK_TO", steps["Summarise"])

    def test_delivery_trigger_matches_the_publisher(self):
        delivery = (ROOT / ".github/workflows/container.yml").read_text(encoding="utf-8")
        name = re.search(r"^name: (.+)$", delivery, re.MULTILINE).group(1)
        workflow = (ROOT / ".github/workflows/deploy-digitalocean.yml").read_text(encoding="utf-8")
        self.assertIn('workflows: ["' + name + '"]', workflow)

    def test_ci_runs_the_policy_tests(self):
        workflow = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        self.assertIn("python3 -B -m unittest discover -s .github/scripts -v", workflow)


    def test_digitalocean_uses_verified_ssh(self):
        workflow = (ROOT / ".github/workflows/deploy-digitalocean.yml").read_text(encoding="utf-8")
        self.assertNotIn("OCI_CLI_", workflow)
        self.assertNotIn("OKE_CLUSTER_OCID", workflow)
        self.assertNotIn("configure-kubectl-oke", workflow)
        self.assertIn("secrets.DO_SSH_KEY", workflow)
        self.assertIn("secrets.DO_KNOWN_HOSTS", workflow)
        self.assertIn("cancel-in-progress: false", workflow)
        ship = (ROOT / "deploy/digitalocean/ship.sh").read_text(encoding="utf-8")
        self.assertIn("StrictHostKeyChecking=yes", ship)
        self.assertNotIn("ssh-keyscan", ship)


if __name__ == "__main__":
    unittest.main()
