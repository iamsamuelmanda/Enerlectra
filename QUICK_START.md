# Developer quick start

The current Enerlectra Platform is maintained in [GitLab](https://gitlab.com/iamsamuelmanda/Enerlectra). This GitHub transition candidate is not yet a supported production release.

Use the current source's package manifests and environment examples. The current runtime requires Node.js 24 and npm 10 or newer. Install dependencies from the root and client manifests; use an isolated development database and test provider accounts.

The current repository's `npm test`, `npm run typecheck:server`, `npm run typecheck:client`, and `npm run build:client` scripts provide the baseline checks. Consult the current CI configuration for browser, security and signed-in acceptance gates.

Never use production credentials or deploy from this verification branch. The application runs on Vercel and the API on Render.
