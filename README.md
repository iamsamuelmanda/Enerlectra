# Current Enerlectra release verification

This isolated CI branch runs the current public GitLab source at an exact immutable commit using standard free GitHub-hosted runners. It does not deploy, copy GitLab history to GitHub, access any secrets, or modify production. Signed-in Peekaboo and provider sandbox tests will remain in GitLab until an equivalent protected GitHub gate is prepared and authorized.
