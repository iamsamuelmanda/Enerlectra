# GitHub engineering setup

GitHub Actions has been restored using standard GitHub-hosted Ubuntu runners. The current deployment and required release checks remain on GitLab during the transition.

Before GitHub becomes the release source:

1. Reconcile the current application source and unfinished branches from GitLab.
2. Exclude local editor state, environment files, generated files, obsolete prototypes and credentials.
3. Reproduce every existing release check, including browser and security tests.
4. Verify protected signed-in acceptance using the isolated test database.
5. Confirm exact release commits and branch protection before any deployment switch.

Do not copy secrets into files, publish historical credentials, or deploy the old GitHub snapshot. Render, Vercel and database configuration remain unchanged until the new release process is proven.
