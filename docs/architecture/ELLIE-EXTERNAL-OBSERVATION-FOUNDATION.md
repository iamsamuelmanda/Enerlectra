# External observation foundation
First isolated implementation, based on main 63a4c45c4b61a03ef91a199bd3707ce0b6a46a35. See docs branch docs/ellie-external-intelligence-groundwork for the programme.
This pure Node domain module validates operator-approved source configuration, normalizes bounded evidence and computes deterministic deduplication keys. It does not fetch URLs, authenticate senders, persist evidence, run a scheduler, invoke Ellie or publish. Transport DNS/IP checks, signed admission, atomic storage and scope integration remain required. Raw content is untrusted; no instructions in it are executed. Tests use synthetic fixtures only.
Run: node --test test/ellie-external-observation.test.mjs
No dependencies, migrations, production changes or cloud resources.
