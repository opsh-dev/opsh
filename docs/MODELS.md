# Models

`opsh` uses a configuration-driven model registry. Add entries under `llm.models`, then choose one with `llm.active`, `/model <id>`, or `opsh models use <id>`.

Model names are never hard-coded. API keys are read only from environment variables; `opsh` never writes a key to configuration, state, task history, or logs.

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
| `id` | yes | Unique selector used by `/model`; letters, numbers, dot, underscore, dash. |
| `label` | no | Display name in the UI. |
| `provider` | yes | `anthropic`, `openai`, or `openai-compatible`. |
| `model` | yes | Model name served by the provider. |
| `apiKeyEnv` | no | Environment variable containing the API key. |
| `baseURL` | for `openai-compatible` | API root, usually ending in `/v1`. |
| `streamUsage` | no | Set `false` if the server rejects `stream_options`. |
| `maxTokensField` | no | `max_tokens` (default) or `max_completion_tokens`. |
| `inputCostPerMTok` | no | Per-model input price. Overrides the global price. |
| `outputCostPerMTok` | no | Per-model output price. Overrides the global price. |

Global request and task limits such as `maxTokens`, `maxTokensPerTask`, and `maxCostUsd` are covered in [Configuration](CONFIGURATION.md).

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
opsh config validate
```

In the TUI:

```text
/model
/model ollama
```

The selection is stored in `~/.local/share/opsh/state.json` (mode `0600`) and overrides `llm.active` at startup. The file stores the selected model id and the last reasoning effort for each model. Restart the TUI after adding or editing model entries; selection itself can change at runtime.

Legacy single-model fields (`llm.provider`, `llm.model`, `llm.apiKeyEnv`, `llm.baseURL`) are accepted when `llm.models` is empty and appear as a model with id `default`.

## Reasoning effort

Reasoning effort is selected per session in the TUI; no configuration is required:

```text
/effort
/effort default
/effort low
/effort medium
/effort high
```

`default` sends no effort field, so the provider applies its own default. Effort is saved per model in `state.json`: switching models restores that model's previous setting, and the selection survives a restart.

Provider mapping:

| Provider | Request field |
| --- | --- |
| `openai`, `openai-compatible` | `reasoning_effort` |
| `anthropic` | `output_config.effort` |

Not every model supports these fields. An unsupported server may ignore the field or reject the request; switch back to `default` if that happens. Effort increases latency and token usage, which can also increase cost.

## Reasoning display

Reasoning display is separate from effort. It is hidden by default and can be changed per session:

```text
/thinking show
/thinking hide
```

`Ctrl+T` toggles it. Set `ui.thinking: true` to show it by default. While hidden, a single `◇ thinking…` line appears during active reasoning.

What is available depends on the provider:

| Provider | Reasoning source |
| --- | --- |
| `anthropic` | Streaming thinking deltas and signed thinking blocks. Blocks are preserved for tool follow-up turns. |
| `openai`, `openai-compatible` | A `reasoning_content` or `reasoning` string when the server exposes one (common with local vLLM, DeepSeek, and Ollama-compatible endpoints). |
| OpenAI reasoning models | Raw chain-of-thought is normally hidden by the API; the UI may show nothing unless the server returns a reasoning field. |

Reasoning is redacted before display and is not written to task history. It can still be verbose and may increase transcript noise, which is why it is opt-in.

## Compatibility notes

- `baseURL` is the API root, usually ending in `/v1`, not the full `/chat/completions` URL.
- `streamUsage: false` avoids sending `stream_options` to servers that reject it. Token usage is then approximated from text length for task caps.
- `maxTokensField: max_completion_tokens` is for servers that reject `max_tokens`.
- The model must support OpenAI-style tool/function calls to drive the agent loop. A chat-only model can be selected, but it cannot run remote commands; `/run` remains available.
- `opsh` enforces a per-request output cap and a per-task token/cost cap. It does not enforce a per-model context window; that is the inference server's responsibility.
- Set per-model prices to `0` for local inference so cost caps do not treat local tokens as spend.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `needs an API key in environment variable ...` | Export that variable in the shell that starts `opsh`. |
| `has no baseURL` | Add `baseURL` to the `openai-compatible` entry. |
| `cannot reach ... endpoint` | Check the URL, port, and that the inference server is running. |
| HTTP 404 | Usually the base URL has an extra path or is missing `/v1`. |
| HTTP 4xx about `stream_options` | Set `streamUsage: false`. |
| HTTP 4xx about `max_tokens` | Set `maxTokensField: max_completion_tokens`. |
| Model chats but never runs tools | Use a tool-capable model/serving configuration, or use `/run`. |
| Configuration rejected | Run `opsh config validate`; unknown keys are errors. |
