# Prepare an independent clean history

A narrowly scoped GitHub Actions job creates one fresh branch from a verified source tree. It never rewrites or deletes existing refs, never accesses provider credentials and never deploys.