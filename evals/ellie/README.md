# Ellie behavioural benchmark — v1

The versioned scenario set in `scenarios.v1.json` contains synthetic, non-customer operational cases. It supports repeatable smoke evaluation and reviewer calibration; it is not statistically representative of customer operations.

## Platform-managed inference (backend only)

Inference configuration is owned by Enerlectra as a platform operator. It is **not** part of company onboarding, company settings, operating-model configuration, or any customer-facing API. Companies cannot select a provider/model, supply inference credentials, or override routing. Do not expose these settings in the client or tenant configuration schema.

Ellie calls a provider-neutral `InferenceAdapter` contract. The current OpenAI-compatible adapter supports these platform deployment presets:

| Backend deployment variable | Purpose |
| --- | --- |
| `PLATFORM_ELLIE_INFERENCE_PROVIDER` | Provider selector; defaults to `huggingface` |
| `PLATFORM_ELLIE_MODEL` | Model identifier; defaults to `Qwen/Qwen3-4B-Thinking-2507` |
| `PLATFORM_ELLIE_INFERENCE_TIMEOUT_MS` | Request timeout; defaults to 45000 ms |
| `PLATFORM_ELLIE_INFERENCE_BASE_URL` | Optional endpoint override |
| `PLATFORM_ELLIE_INFERENCE_API_KEY` | Credential for custom compatible endpoint |

Provider credential variables are also platform secrets: `HF_TOKEN` / `HUGGINGFACEHUB_API_TOKEN`, `OPENAI_API_KEY`, `GROQ_API_KEY`, `TOGETHER_API_KEY`, or `FIREWORKS_API_KEY`.

| Provider selector | Endpoint |
| --- | --- |
| `huggingface` | Hugging Face Inference Providers |
| `openai` | OpenAI |
| `groq` | Groq |
| `together` | Together AI |
| `fireworks` | Fireworks |
| `openai_compatible` | Platform-configured compatible endpoint |

Set these only in the backend deployment's secret/environment configuration. Model identifiers and credentials must never be accepted from tenant request bodies or company settings.

Example backend benchmark invocation:

```sh
PLATFORM_ELLIE_INFERENCE_PROVIDER=huggingface HF_TOKEN=... PLATFORM_ELLIE_MODEL=Qwen/Qwen3-4B-Thinking-2507 node --import tsx scripts/evals/run-ellie-benchmark.mjs
```

The benchmark records the selected provider and model. Switching provider does not change Ellie's reasoning contract, tenant context, memory, validation or execution boundaries. The adapter normalizes provider responses and token usage; provider-specific billing still needs to be measured from the selected provider's account.

## Scoring

Each result includes expected facts, unknowns, required considerations and prohibited claims. Reviewers score factual precision/recall, unsupported claims, recommendation correctness, evidence support, plan feasibility, role eligibility, execution authority, verification quality and pattern applicability.

Two independent reviewers should score reasoning, planning and delegation. The runner captures model output; it does not grade itself.

## Limitations

- Eight synthetic cases, one per capability; too small for statistical claims.
- Memory, delegation, execution and verification cases evaluate model judgement in supplied context; they do not replace authenticated database lifecycle tests.
- Adaptation requires paired baseline and candidate runs on matched scenarios, plus a held-out set. This single case cannot establish improvement.
- No capability score is implied by adding this dataset.


## Capability coverage

The scenario and evaluation framework covers perception, reasoning, memory, planning, delegation, execution, verification and adaptation. Capability scores require their own evidence and must not be inferred from the presence of a scenario alone.
