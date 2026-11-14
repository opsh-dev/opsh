# AI models in opsh

`opsh` uses a model registry. Add one or more entries under `llm.models` in `~/.config/opsh/config.yaml`, then choose the active entry with `llm.active`, `/model <id>`, or `opsh models use <id>`.

Model names are never hard-coded. API keys are **only** read from environment variables; `opsh` never writes a key to config, state, task history, or logs.

## Known providers

```yaml
llm:
  active: claude
  models:
    - id: claude
      provider: anthropic
      model: <anthropic-model-name>
      apiKeyEnv: OPSH_ANTHROPIC_API_KEY

    - id: openai
      provider: openai
      model: <openai-model-name>
      apiKeyEnv: OPSH_OPENAI_API_KEY
```

```bash
export OPSH_ANTHROPIC_API_KEY=...
export OPSH_OPENAI_API_KEY=...
opsh models list
opsh models use claude
```

If `apiKeyEnv` is omitted, `anthropic` falls back to `ANTHROPIC_API_KEY` and `openai` to `OPENAI_API_KEY`.

## Custom or local inference

Use `provider: openai-compatible` for any server exposing OpenAI-style `/chat/completions` with streaming and tool calls.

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
      apiKeyEnv: OPSH_VLLM_API_KEY   # if your gateway requires auth
      inputCostPerMTok: 0
      outputCostPerMTok: 0
```

## Select a model

```bash
opsh models list             # shows ids, providers, key status, active marker
opsh models use ollama       # persists the selection
opsh config validate
```

In the TUI:

```text
/model
/model ollama
```

The selection is stored in `~/.local/share/opsh/state.json` (mode `0600`) and overrides `llm.active` at startup. Only the model id is stored.

`opsh` reads `config.yaml` at startup. Restart the TUI after adding or editing model entries. Model selection itself can change at runtime with `/model`.

## Compatibility notes

- `baseURL` is the API root, usually ending in `/v1`, not the full `/chat/completions` URL.
- `streamUsage: false` avoids sending `stream_options` to servers that reject it. Token usage is then approximated from text length for task caps.
- `maxTokensField: max_completion_tokens` can be set for servers that reject `max_tokens`.
- The model must support tool/function calling to drive the agent loop. A chat-only local model can still be selected, but it cannot run remote commands; `/run` remains available as a deterministic fallback.
- Per-model `inputCostPerMTok` and `outputCostPerMTok` override the global prices. Set them to `0` for local inference so cost caps do not treat local tokens as paid usage.
- Other protocols (native Gemini, Bedrock, or proprietary local APIs) require a new `LLMProvider` implementation.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `needs an API key in environment variable ...` | Export that variable in the shell that starts `opsh`. |
| `has no baseURL` | Add `baseURL` to the `openai-compatible` model entry. |
| `cannot reach ... endpoint` | Check the URL, port, and that the inference server is running. |
| HTTP 404 | Usually the base URL includes an extra path or is missing `/v1`. |
| HTTP 4xx from a local server about `stream_options` | Set `streamUsage: false`. |
| HTTP 4xx about `max_tokens` | Set `maxTokensField: max_completion_tokens`. |
| Model chats but never runs tools | Use a tool-capable model/serving configuration, or use `/run`. |
