# Main release gate verification

The main-branch release process requires a successful aggregate GitLab pipeline before Render auto-deploys under the existing checks-pass policy.

For each release, verify the pipeline status itself, not only individual job results. Confirm all required jobs and authenticated live gates have succeeded, then verify the deployed Render commit and production health endpoint.

Do not bypass protected jobs or manually force a production deployment to reconcile a stale or inconsistent pipeline status.
