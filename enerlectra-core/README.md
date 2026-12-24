# enerlectra-core

The intelligence layer of Enerlectra. The server (`server/src`) imports it as `enerlectra-core` (see `tsconfig.server.json` and the root `package.json`).

## What is here

| Folder | What it does |
|---|---|
| `src/ai/` | Ellie: reasoning, the capability registry (what Ellie can do), the inference adapter that talks to AI models, and the model council |
| `src/domain/intelligence/` | The context Ellie gets about each organisation, intent resolution, the Ellie worker, and external observation (public market and tender sources) |
| `src/core/` | The kernel's command bus, event bus and store, message routing and workflow engine |
| `src/adapters/whatsapp/` | WhatsApp webhook handling |
| `src/bootstrap/` | Creates the kernel |

`src/index.ts` is the entry point.

## History

This folder began as the settlement engine for the earlier energy-trading product (clusters, ownership snapshots, treasury). Those documents, sample data and scripts were removed; they remain in git history.

Never put credentials in this folder or anywhere in the repository. Use the hosting platform's environment variables.
