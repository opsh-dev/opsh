# Models

`opsh` uses a configuration-driven model registry plus a built-in provider catalog. Add entries under `llm.models`, or run `/models` in the TUI to choose a provider preset and store its API key. Choose the active model with `llm.active`, `/models`, or `opsh models use <id>`.

Model ids live in configuration or the provider catalog, never in the agent loop. Keys come from environment variables or the local credential store; they are never written to `config.yaml`, task history, audit entries, or logs.

## Provider presets in the TUI

`/models` groups your configured `llm.models` entries under **Custom**, then lists every model from providers that already have a key, grouped under the provider name. Groups are sorted by provider name; custom entries keep their `config.yaml` order. The active model stays listed even if its key is removed, so it can be replaced knowingly. The **Providers** section has **Connect a provider…** and, when a stored key exists, **Disconnect a provider…**. **Remove configured model…** appears under **Custom** when there are entries to remove. All pickers have a search field that matches the visible name, and rows show names only. When nothing is configured and no provider has a key, `/models` opens the provider picker directly.

The catalog is fetched from [models.dev](https://models.dev), cached for five minutes, and refreshed in the background. The cache lives at `~/.local/share/opsh/models.json` (mode `0600`). If the network is unavailable, opsh uses the last cached catalog, then falls back to a small bundled list. When it has to use that bundled list, it shows a warning and points to `llm.models` for anything else. Providers whose API cannot be reached through one of opsh's adapters are skipped, as are deprecated and non-chat models.

```text
/models
  → search models (grouped by Custom / provider)
  → Remove configured model…
  → Connect a provider…
    → search provider
      → API key prompt, if the provider has no key yet
        → search model
  → Disconnect a provider…
    → search connected provider
      → removes its stored key
```

Choosing a provider whose key is missing opens a hidden input for the API key. The key is saved to `~/.local/share/opsh/auth.json` with mode `0600`, then every model from that provider is available. Environment variables named by `apiKeyEnv` take precedence over stored keys. Providers backed by an environment key do not offer the update row; edit that variable in the shell that starts `opsh` instead.

The same menu has **Set API key…** for providers with a stored or missing key, so a rotated key can be replaced without editing files. A provider with a stored key also offers **Disconnect provider…**, which removes the key from `auth.json` and removes that provider's models from `/models`. The **Providers** section has **Disconnect a provider…** as a direct shortcut. Environment-backed keys cannot be disconnected from the TUI; unset the variable in the shell that starts `opsh`.

Configured entries can be removed without leaving `/models`: choose **Remove configured model…** under **Custom**, then pick the entry. The TUI deletes it from `llm.models` in `config.yaml` while keeping the rest of the file and its comments. Project-local entries are reported instead, because `opsh.yaml` owns the array when it defines one.

Preset selections are normal model ids. `opsh models use claude-sonnet-4-6` works, and the selection survives a restart because the model id is stored in `state.json`. Models that only exist in the fetched catalog use a provider-qualified id such as `anthropic/claude-fable-5-2`.

The bundled fallback is curated and may lag a provider's newest releases. A fetched or cached models.dev catalog normally lists them automatically; anything missing can still be added manually under `llm.models`.

## Model entry

```yaml
llm:
  active: local
  models:
    - id: local
      label: Local model            # optional display name
      provider: openai-compatible
      model: <served-model-name>
      baseURL: http://127.0.0.1:11434/v1
      # apiKeyEnv: OPSH_LOCAL_API_KEY
      # streamUsage: false
      # maxTokensField: max_completion_tokens
      inputCostPerMTok: 0
      outputCostPerMTok: 0
```

| Key | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Unique selector used by `/models`; letters, numbers, dot, underscore, dash. |
| `label` | no | Display name in the UI. |
| `provider` | yes | `anthropic`, `openai`, `openai-compatible`, `openai-responses`, or `gemini`. |
| `preset` | no | Named defaults for a common provider (see below). |
| `model` | yes | Model name served by the provider. |
| `apiKeyEnv` | no | Environment variable containing the API key. |
| `baseURL` | for `openai-compatible` | API root, usually ending in `/v1`. |
| `apiKeyHeader` | no | Send the key in this header instead of `Authorization: Bearer` (for example `api-key` for Azure). |
| `headers` | no | Extra request headers, for gateways. Keep secrets in `apiKeyEnv`. |
| `temperature` | no | Per-model temperature; `null` omits the field for models that reject it. |
| `maxOutputTokens` | no | Per-model output cap; `maxTokens` is clamped to this. |
| `contextWindow` | no | Context size used for prompt budgeting. When omitted on an `openai-compatible` endpoint, opsh tries to read `max_model_len` (or a common equivalent) from `/v1/models` and falls back to the character budget if that request fails. |
| `supportsThinking` / `supportsVision` | no | Capability hints passed to the provider. |
| `supportsTools` | no | Informational: filled from the model catalog and accepted in config, but opsh always sends its tools, so the model must support tool calls. |
| `promptCaching` | no | Anthropic prompt caching; defaults to `llm.promptCaching`. |
| `requestTimeoutMs`, `streamIdleTimeoutMs`, `maxRetries`, `retryBaseDelayMs`, `retryMaxDelayMs`, `retryMaxElapsedMs` | no | Per-model overrides for the global transport and retry settings. |
| `streamUsage` | no | Set `false` if the server rejects `stream_options`. |
| `maxTokensField` | no | `max_tokens` (default) or `max_completion_tokens`. |
| `inputCostPerMTok` | no | Per-model input price. Overrides the global price. |
| `outputCostPerMTok` | no | Per-model output price. Overrides the global price. |
| `cacheReadCostPerMTok` / `cacheWriteCostPerMTok` | no | Cached-input prices; omitted values fall back to the input price. |

Global request and task limits such as `maxTokens` and `maxCostUsd` are covered in [Configuration](CONFIGURATION.md). There is no cumulative task token cap: context compaction is the normal bound.

## Configuration presets

Presets fill `baseURL`, `apiKeyEnv`, token-field, and capability defaults so common providers need less configuration. Explicit model fields always win.

```yaml
llm:
  models:
    - id: deepseek
      provider: openai-compatible
      preset: deepseek
      model: deepseek-chat
```

Available presets: `openrouter`, `deepseek`, `groq`, `mistral`, `xai`, `together`, `deepinfra`, `perplexity`, `fireworks`, `cerebras`, `ollama`, `vllm`, `lmstudio`, `gemini`, `gemini-compatible`, `azure-openai`, `azure-openai-responses`.

For presets with local defaults (`ollama`, `vllm`, `lmstudio`), override `baseURL` when the server is not on localhost.

## Known providers

### Anthropic

```yaml
llm:
  models:
    - id: claude
      provider: anthropic
      model: <anthropic-model-name>
      apiKeyEnv: OPSH_ANTHROPIC_API_KEY
```

If `apiKeyEnv` is omitted, `ANTHROPIC_API_KEY` is used.

### OpenAI

```yaml
llm:
  models:
    - id: openai
      provider: openai
      model: <openai-model-name>
      apiKeyEnv: OPSH_OPENAI_API_KEY
```

If `apiKeyEnv` is omitted, `OPENAI_API_KEY` is used.

### OpenAI Responses

Use `provider: openai-responses` for the `/v1/responses` API (GPT-5 and newer reasoning models):

```yaml
llm:
  models:
    - id: gpt5
      provider: openai-responses
      model: gpt-5
      baseURL: https://api.openai.com/v1
      apiKeyEnv: OPENAI_API_KEY
```

The Responses adapter supports streaming text, reasoning summaries (shown as thinking deltas), function calls, and usage details.

For Azure, add `preset: azure-openai-responses` (which sets `apiKeyHeader: api-key` and `AZURE_OPENAI_API_KEY`) and point `baseURL` at the Azure resource endpoint.

### Gemini

Native Gemini support uses `generateContent` with tool calling and thinking budgets:

```yaml
llm:
  models:
    - id: gemini
      provider: gemini
      model: gemini-2.5-pro
      apiKeyEnv: GEMINI_API_KEY
```

If `apiKeyEnv` is omitted, `GEMINI_API_KEY` or `GOOGLE_API_KEY` is used. Set `reasoningEffort` via `/effort` to map to a Gemini thinking budget (`low` 1024, `medium` 4096, `high` 8192).

Gemini also exposes an OpenAI-compatible endpoint. Use `preset: gemini-compatible` if you prefer the compatible path:

```yaml
    - id: gemini-compat
      provider: openai-compatible
      preset: gemini-compatible
      model: gemini-2.5-pro
```

## Custom and local inference

Use `provider: openai-compatible` for any server exposing OpenAI-style `/chat/completions` with streaming and tool calls. This covers Ollama, LM Studio, llama.cpp server, vLLM, LocalAI, and similar services.

### Ollama

```yaml
llm:
  active: ollama
  models:
    - id: ollama
      provider: openai-compatible
      model: qwen2.5-coder:14b
      baseURL: http://127.0.0.1:11434/v1
      streamUsage: false
      inputCostPerMTok: 0
      outputCostPerMTok: 0
```

### LM Studio

```yaml
llm:
  models:
    - id: lmstudio
      provider: openai-compatible
      model: <loaded-model-id>
      baseURL: http://127.0.0.1:1234/v1
      streamUsage: false
      inputCostPerMTok: 0
      outputCostPerMTok: 0
```

### vLLM

```yaml
llm:
  models:
    - id: vllm
      provider: openai-compatible
      model: <served-model-name>
      baseURL: http://gpu-box:8000/v1
      apiKeyEnv: OPSH_VLLM_API_KEY   # only if the gateway requires auth
      inputCostPerMTok: 0
      outputCostPerMTok: 0
```

For a local server with no authentication, omit `apiKeyEnv`. For a remote endpoint or gateway, prefer TLS and an environment-provided key.

## Select a model

```bash
opsh models list             # ids, providers, key status, active marker
opsh models use ollama       # persist the selection
opsh models remove ollama    # delete an llm.models entry
opsh config validate
```

In the TUI, run `/models` and choose a configured model or a provider preset. The selection is stored in `~/.local/share/opsh/state.json` (mode `0600`) and overrides `llm.active` at startup. The file also stores the last reasoning effort for each model plus UI preferences such as the color theme and sidebar layout. Restart the TUI after adding or editing model entries; selection itself can change at runtime.

Stored API keys live separately in `~/.local/share/opsh/auth.json` (mode `0600`). Use **Disconnect provider…** in `/models` to remove a stored key and stop listing that provider's models, or use **Set API key…** to replace it. Environment variables are managed by the shell.

Legacy single-model fields (`llm.provider`, `llm.model`, `llm.apiKeyEnv`, `llm.baseURL`) are accepted when `llm.models` is empty and appear as a model with id `default`.

## Reasoning effort

Reasoning effort is selected per session in the TUI; no configuration is required:

Run `/effort` and choose `default`, `low`, `medium`, or `high` from the picker. The value is saved per model.

`default` sends no effort field, so the provider applies its own default. Effort is saved per model in `state.json`: switching models restores that model's previous setting, and the selection survives a restart.

Provider mapping:

| Provider | Request field |
| --- | --- |
| `openai`, `openai-compatible` | `reasoning_effort` |
| `openai-responses` | `reasoning.effort` |
| `anthropic` | `output_config.effort` |
| `gemini` | `generationConfig.thinkingConfig.thinkingBudget` |

Not every model supports these fields. An unsupported server may ignore the field or reject the request; switch back to `default` if that happens. Effort increases latency and token usage, which can also increase cost.

## Reasoning display

Reasoning is separate from effort. It appears in the expanded execution trace of an agent turn: press `Ctrl+O` or click the summary line, then click a `Thought` row to reveal its text. Reasoning rows start collapsed to keep the trace compact.

What is available depends on the provider:

| Provider | Reasoning source |
| --- | --- |
| `anthropic` | Streaming thinking deltas and signed thinking blocks. Blocks are preserved for tool follow-up turns. |
| `openai`, `openai-compatible` | A `reasoning_content` or `reasoning` string when the server exposes one (common with local vLLM, DeepSeek, and Ollama-compatible endpoints). |
| OpenAI reasoning models | Raw chain-of-thought is normally hidden by the API; the UI may show nothing unless the server returns a reasoning field. |
| `openai-responses` | Reasoning summaries from the Responses stream. |
| `gemini` | Thought parts; signatures are preserved when Gemini returns them. |

Reasoning is redacted before display and is not written to task history. It can still be verbose, so it stays inside the collapsible execution trace.

## Compatibility notes

- `baseURL` is the API root, usually ending in `/v1`, not the full `/chat/completions` URL.
- `streamUsage: false` avoids sending `stream_options` to servers that reject it. Token usage is then approximated from text length for cost accounting.
- `maxTokensField: max_completion_tokens` is for servers that reject `max_tokens`.
- The model must support OpenAI-style tool/function calls to drive the agent loop. A chat-only model can be selected, but it cannot run remote commands; `/run` remains available.
- `opsh` enforces a per-request output cap and an optional per-task cost cap. Context compaction keeps each request inside the window; there is no cumulative token cap. When `contextWindow` is set or discovered from an `openai-compatible` endpoint, it drives token-aware compaction and context-overflow recovery; writing a checkpoint makes one extra model call, billed and counted toward `maxCostUsd`. The inference server still enforces its own limit.
- Transient `408`, `409`, `425`, `429`, `5xx`, network failures, and stream timeouts are retried with exponential backoff and jitter. Retries stop at `llm.maxRetries`, `llm.retryMaxElapsedMs`, or when the provider reports an exhausted quota. A stalled stream is cancelled after `llm.streamIdleTimeoutMs`; one attempt is bounded by `llm.requestTimeoutMs`.
- Provider failures are normalized before retry decisions. A `429` with rate-limit details is retried, while account/quota exhaustion (`insufficient_quota`, Google `QuotaFailure`, billing limits) fails immediately with an actionable message. Errors delivered inside a `200` SSE stream, such as a Gemini `RESOURCE_EXHAUSTED` event, are handled the same way as an HTTP failure.
- The active turn shows a retry countdown and attempt number. Pressing Esc twice or running `/stop` cancels the request or the backoff wait. A model call is not retried after assistant text or reasoning has started, so partial answers are never duplicated.
- Anthropic prompt caching is enabled by default (`llm.promptCaching: true`). Cache reads and writes are counted separately and priced with `cacheReadCostPerMTok` / `cacheWriteCostPerMTok` when set.
- Set per-model prices to `0` for local inference so cost caps do not treat local tokens as spend.

## Debug logging

Set `OPSH_LLM_DEBUG=1` to write one JSON line per provider request/response to stderr, with the provider, model, status, attempt, tool count, and token usage. Prompts, response bodies, and API keys are never logged. This is useful when diagnosing retries or a provider that rejects `stream_options`/`max_tokens`.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `needs an API key ...` | Export that variable in the shell that starts `opsh`, or run `/models` and enter the key for the provider preset. |
| `has no baseURL` | Add `baseURL` to the `openai-compatible` entry. |
| `cannot reach ... endpoint` | Check the URL, port, and that the inference server is running. |
| HTTP 404 | Usually the base URL has an extra path or is missing `/v1`. |
| HTTP 4xx about `stream_options` | Set `streamUsage: false`. |
| HTTP 4xx about `max_tokens` | Set `maxTokensField: max_completion_tokens`. |
| Model chats but never runs tools | Use a tool-capable model/serving configuration, or use `/run`. |
| Configuration rejected | Run `opsh config validate`; unknown keys are errors. |
