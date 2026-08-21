# Locally Hosted Models — Design

**Date:** 2026-08-21
**Status:** Approved, pending implementation plan
**Scope:** Let the agent use locally hosted models for text, image, and narration generation, selectable during setup.

## Problem

Every AI provider the agent supports today requires a cloud API key. `utils/ai-text-service.js`
exposes a `PROVIDERS` registry (OpenAI, OpenRouter, Kimi, MiMo, GLM) where each entry is
`{name, baseURL, defaultModel, models, envKey}` and `_init` only accepts a provider when an API
key is present. `utils/ai-video-generator.js` hard-branches image generation to OpenAI or Gemini
and throws otherwise; narration runs a fixed ElevenLabs -> OpenAI -> Gemini -> simulate chain.

Users who run Ollama, LM Studio, llama.cpp, vLLM, Automatic1111, or ComfyUI on their own hardware
cannot use this agent at all without paying a cloud provider. There is no way to express "my model
lives at a URL I control."

## Goals

1. Text generation against any local OpenAI-compatible server, with Ollama and LM Studio as
   named presets and a custom-URL escape hatch.
2. Image generation against Automatic1111-family SD WebUI, ComfyUI, or a local
   OpenAI-compatible images endpoint.
3. Narration against a local OpenAI-compatible `/audio/speech` endpoint.
4. Local and cloud providers mix freely, chosen independently per capability.
5. Both setup surfaces (`walkthrough.js` and `utils/credential-manager.js`) offer local options,
   discovering the models the user has actually installed rather than asking them to type names.

## Non-Goals

- No rewrite of the existing cloud providers. They keep their current code paths and semantics.
- No new runtime dependency. Local HTTP work uses `axios`, already a dependency.
- No local video generation. Replicate stays the only AI video backend; the slideshow renderer
  remains the fallback.
- No automatic installation or lifecycle management of local servers. The agent connects to a
  server the user already runs.

## Approach

A single new module owns everything local-specific; the existing services gain thin integration
points. Two alternatives were considered and rejected:

- **Extend the existing files in place.** `ai-video-generator.js` is already 818 lines and the
  ComfyUI job protocol alone is ~120 more; `credential-manager.js` is 716 lines of
  copy-paste-per-provider that would grow by ~200. Host/port handling, health probes, and model
  discovery would be smeared across four files with no way to test them without a live server.
- **Full provider abstraction** (`TextProvider`/`ImageProvider`/`SpeechProvider` interfaces, all
  cloud providers ported onto them). Cleanest end state, but it rewrites every working provider
  and the tests guarding them for a feature that does not require it. YAGNI.

The chosen approach keeps the new complexity — ComfyUI's async protocol, health probing, live
model discovery — behind one seam, and is the only option where those parts are unit-testable
without a GPU in CI.

### Consumers need no changes

The seven agents only construct `AITextService` / `AIVideoGenerator` and read `providerName`.
`agents/thumbnail-designer-agent.js` composes thumbnails with `sharp` locally and never calls an
image API. The integration surface is therefore exactly five source files plus config, docs, and
tests.

## Architecture

### New module: `utils/local-providers.js`

Exports:

```js
LOCAL_TEXT_RUNTIMES    // ollama | lmstudio | custom -> {label, defaultBaseURL, setupUrl, docs}
LOCAL_IMAGE_BACKENDS   // sdwebui | comfyui | openai-compat -> {label, defaultBaseURL, setupUrl}
probeLocalText(baseURL, apiKey, http)     // -> {ok, models: [], error}
probeLocalImage(backend, baseURL, http)   // -> {ok, models: [], error}
probeLocalTTS(baseURL, http)              // -> {ok, models: [], error}
generateLocalImage(config, prompt, outputPath, http)
generateLocalTTS(config, text, outputPath, http)
resolveLocalImageConfig(credentials)      // credentials + env -> config | null
resolveLocalTTSConfig(credentials)        // credentials + env -> config | null
describeProbeError(error, backend)        // ECONNREFUSED etc. -> actionable message
```

Every network-touching function takes `http` as its last parameter, defaulting to `axios`. This is
the seam that makes ComfyUI polling and SD WebUI base64 handling testable with no network and no
new dependency.

### New file: `config/comfyui-workflow.default.json`

A standard SDXL txt2img graph in ComfyUI's API format:
`CheckpointLoaderSimple -> 2x CLIPTextEncode -> EmptyLatentImage -> KSampler -> VAEDecode -> SaveImage`.

## Text path (`utils/ai-text-service.js`)

Three entries appended to `PROVIDERS`:

```js
ollama: {
  name: 'Ollama (local)', local: true,
  defaultBaseURL: 'http://localhost:11434/v1',
  defaultModel: null, models: [],
  envKey: 'LOCAL_AI_BASE_URL', apiKeyEnvKey: 'LOCAL_AI_API_KEY',
  tokenParam: 'max_tokens',
},
lmstudio: { /* as above, defaultBaseURL: 'http://localhost:1234/v1' */ },
custom:   { /* as above, defaultBaseURL: null */ },
```

Three behaviour changes, each load-bearing:

1. **`envKey` means "the variable that signals this provider is configured."** For local providers
   that variable holds the base URL, not a key. Defining it this way keeps
   `CredentialManager.hasAITextProvider()` and the walkthrough's env-clearing loops
   (`Object.values(PROVIDERS).map(p => p.envKey)`) correct with no edits to either loop.
2. **`_init`'s env auto-detect resolves local config once, not per preset.** Today the loop
   passes `process.env[preset.envKey]` as the API key. For a local preset that value is a URL, so
   local detection is a dedicated step rather than another turn of the cloud loop: if
   `LOCAL_AI_BASE_URL` is set, `_init` initialises the **`custom`** preset with that URL,
   `LOCAL_AI_MODEL` as the model, and `LOCAL_AI_API_KEY` (or the sentinel `'local'`) as the key.
   All three local presets deliberately share the same `envKey`, so resolving to `custom` avoids
   both the undefined iteration order of "whichever local preset comes first" and a misleading
   `providerName` of "Ollama" for a server that may be LM Studio. Preset identity affects only the
   display name once the base URL is explicit; a user who wants the Ollama label picks it in the
   wizard, which writes `provider: 'ollama'` to credentials.
3. **`generateText` honours `preset.tokenParam`.** The current code sends
   `max_completion_tokens` first and retries with `max_tokens` only on a 400 that mentions it.
   Ollama and llama.cpp silently ignore unknown fields instead of returning that 400, so the
   retry never fires and every local generation truncates at the server's default token limit.
   Local presets therefore send `max_tokens` first. `tokenParam` is absent on every cloud preset
   and defaults to `max_completion_tokens`, so those paths are byte-for-byte unchanged. The
   existing retry-on-400 fallback is preserved in both directions.

`baseURL` comes from credentials rather than the preset, because the user chooses the host:
`_initOpenAICompatible(preset, apiKey, model, baseURL)` gains an optional fourth argument that
overrides `preset.baseURL`. The OpenAI SDK rejects an empty `apiKey`, so local connections use
the sentinel string `'local'` — Ollama and LM Studio ignore it, and vLLM honours a real token
when the user supplies one.

`this.model` for a local provider is whatever the user selected during setup. There is no
`defaultModel` fallback because the installed model set is only knowable by probing.

## Image path

`AIVideoGenerator.generateImage()` gains one branch ahead of the existing two:

```js
if (this.localImage) return generateLocalImage(this.localImage, prompt, imagePath, this.http);
```

`this.localImage` is populated in the constructor from `resolveLocalImageConfig(credentials)`.
`this.http` defaults to `axios` and exists so tests can inject a fake.

`generateVisualAssets()`'s early bail-out — currently `if (!this.openai && !this.gemini)` — widens
to include `this.localImage`, otherwise a local-only setup silently falls through to simulated
gradients.

### Backend: `sdwebui`

`POST {baseURL}/sdapi/v1/txt2img` with
`{prompt, negative_prompt, width, height, steps, cfg_scale, sampler_name, override_settings: {sd_model_checkpoint}}`
returning `{images: [base64]}`. The adapter strips a `data:image/...;base64,` prefix if a fork
adds one, then writes the buffer. Model list and health: `GET {baseURL}/sdapi/v1/sd-models`.

### Backend: `comfyui`

1. `POST {baseURL}/prompt` with `{prompt: <patched workflow>, client_id}` -> `{prompt_id}`.
2. Poll `GET {baseURL}/history/{prompt_id}` every 1500 ms until the id appears, capped by
   `LOCAL_IMAGE_TIMEOUT_MS` (default 300000).
3. From `history[prompt_id].outputs`, take the first node carrying `images[]`.
4. `GET {baseURL}/view?filename=&subfolder=&type=output` as `arraybuffer`, write to disk.

Model list: `GET {baseURL}/object_info/CheckpointLoaderSimple`, reading
`.CheckpointLoaderSimple.input.required.ckpt_name[0]`. Health: `GET {baseURL}/system_stats`.

**Workflow templating is by token, not node id.** The bundled template carries literal
`__PROMPT__`, `__NEGATIVE__`, `__WIDTH__`, `__HEIGHT__`, `__SEED__`, and `__CKPT__` placeholders,
and the adapter deep-substitutes them with type coercion (numbers stay numbers). A user pointing
`workflowPath` at their own exported graph only needs to paste those tokens into the fields they
want driven — no node-id knowledge required, and nothing breaks when they swap a sampler. Sniffing
`class_type` to locate nodes was rejected as fragile for exactly that reason.

`__SEED__` is filled with a fresh random integer per call so repeated generations differ.

### Backend: `openai-compat`

The existing OpenAI SDK pointed at a local `baseURL`, calling `images.generate({model, prompt, size, n: 1})`
and reusing the `b64_json`-or-`url` handling already present in `generateOpenAIImage`. Model list
and health: `GET {baseURL}/models`.

### Defaults

Default image size is 1344x768 — SDXL-native and 16:9, matching what the slideshow renderer and
YouTube expect. Overridable per-config and via `LOCAL_IMAGE_SIZE`.

## Narration path

`generateLocalTTS` posts to `{baseURL}/audio/speech` with
`{model, input, voice, response_format: 'mp3'}` and `responseType: 'arraybuffer'`, writing the
buffer exactly as the existing `generateOpenAITTS` does. This covers openedai-speech,
Kokoro-FastAPI, and LocalAI. No FFmpeg transcode is needed — unlike the Gemini path, these
servers return a real container.

`this.localTTS` is populated in the `AIVideoGenerator` constructor from
`resolveLocalTTSConfig(credentials)`, mirroring `this.localImage`, and `generateTTSAudio` checks it
first in the chain described under Provider priority.

## Configuration

`config/credentials.json` shape:

```json
{
  "aiProvider": {
    "provider": "ollama",
    "baseURL": "http://localhost:11434/v1",
    "apiKey": "",
    "model": "llama3.3:70b"
  },
  "localMedia": {
    "image": {
      "backend": "sdwebui",
      "baseURL": "http://127.0.0.1:7860",
      "model": "sd_xl_base_1.0.safetensors",
      "width": 1344,
      "height": 768,
      "steps": 30,
      "cfgScale": 7,
      "negativePrompt": "",
      "workflowPath": null
    },
    "tts": {
      "baseURL": "http://127.0.0.1:8000/v1",
      "model": "tts-1",
      "voice": "alloy"
    }
  }
}
```

Environment equivalents, for users who configure by `.env` instead of the wizard:

| Variable | Purpose |
| --- | --- |
| `LOCAL_AI_BASE_URL` | Text server base URL; presence signals a local text provider |
| `LOCAL_AI_MODEL` | Text model id |
| `LOCAL_AI_API_KEY` | Optional bearer token (vLLM, gated proxies) |
| `LOCAL_IMAGE_BACKEND` | `sdwebui` \| `comfyui` \| `openai-compat` |
| `LOCAL_IMAGE_BASE_URL` | Image server base URL |
| `LOCAL_IMAGE_MODEL` | Checkpoint name |
| `LOCAL_IMAGE_SIZE` | `WIDTHxHEIGHT`, e.g. `1344x768` |
| `LOCAL_IMAGE_STEPS` | Sampler steps |
| `LOCAL_IMAGE_CFG_SCALE` | Classifier-free guidance scale |
| `LOCAL_IMAGE_NEGATIVE_PROMPT` | Default negative prompt |
| `LOCAL_IMAGE_TIMEOUT_MS` | ComfyUI poll timeout, default 300000 |
| `COMFYUI_WORKFLOW_PATH` | Override the bundled workflow template |
| `LOCAL_TTS_BASE_URL` | Narration server base URL |
| `LOCAL_TTS_MODEL` | Narration model id |
| `LOCAL_TTS_VOICE` | Narration voice id |

Credentials take precedence over environment variables, matching the existing
`credentials.x?.apiKey || process.env.X` pattern throughout the codebase.

## Provider priority

Text picks exactly one provider, as it does today — no fallback chain, no change in semantics.

For images and narration, an explicitly configured local backend runs **first**, then the existing
chain:

- Images: `local -> OpenAI -> Gemini -> gradient simulation`
- Narration: `local -> ElevenLabs -> OpenAI -> Gemini -> simulation`

Rationale: configuring a local backend is a deliberate act and costs nothing per call, so it
should win over a key that happens to be present. Errors still fall through to whatever cloud
providers are configured, so reliability does not regress. This gives per-capability mixing —
local text with cloud images, or the reverse — without a global mode flag.

## Setup experience

One shared flow, used by both `walkthrough.js` and `CredentialManager`:

1. Pick a runtime (Ollama / LM Studio / custom URL).
2. Confirm the base URL, pre-filled from the preset's `defaultBaseURL`. The `custom` runtime has
   no default, so it prompts for a URL with no pre-filled value and validates that the input
   parses as an HTTP(S) URL before probing.
3. Probe the server and **list the models the user actually has installed**.
4. Pick a model from that list.
5. Optionally supply a bearer token.
6. Run the existing live "Reply with the single word OK" test through a real `AITextService`.

Media backends get the same probe-then-list treatment for checkpoints and voices.

When a probe fails, `describeProbeError` maps the failure to something actionable — `ECONNREFUSED`
against an Ollama URL becomes "Nothing is listening on that port. Is Ollama running? Start it with
`ollama serve`." — rather than surfacing a raw stack trace. A user can always skip and configure
later, consistent with every other step in the walkthrough.

`AI_PROVIDER_GUIDE` entries for local runtimes carry `kind: 'local'` and a `setupUrl` pointing at
install docs, in place of the `keyUrl` that cloud entries use.

`utils/production-readiness-service.js` `probeImage` widens its
`if (!generator.openai && !generator.gemini)` guard to include `localImage`, and the
`image_provider` remediation string gains a mention of local backends.

## Testing

`test.js` is a bespoke runner: a list of named async methods that throw on failure, run by
`node test.js`. New tests follow that style. All network interaction is faked through the injected
`http` parameter — no test requires a running local server, a GPU, or a new dependency.

### Existing assertions that must change

Three currently-passing assertions encode the "every provider has an API key and a static model
list" premise and must be updated deliberately:

1. **`testWalkthroughModule`** requires every `AI_PROVIDER_GUIDE` entry to have truthy `keyUrl`,
   `models`, and `defaultModel`. Local entries have no key URL and no static model list, and
   `defaultModel: null` is falsy. The field-presence loop gains a `kind: 'local'` branch that
   checks `setupUrl` and `defaultBaseURL` instead, and skips the
   `models.includes(defaultModel)` check for local entries — there is nothing to compare until a
   server is probed. The separate `PROVIDERS[id].models` drift check continues to pass for local
   ids because both sides are empty arrays.
2. **`CredentialManager.hasAITextProvider()`** must accept `aiProvider.baseURL` when the provider
   is local, not only `aiProvider.apiKey`. Without this a working local setup reports as "missing
   credentials," and `testWalkthroughModule`'s `save() -> getMissingCredentials()` round-trip
   fails for all three local entries. `getMissingCredentials()`'s message text is updated to
   mention local providers.
3. **`testGeminiMediaProvider`** must add the new `LOCAL_*` variables to the env-vars it clears
   for isolation, or a developer with a local server configured in their own `.env` gets a false
   pass.

### New coverage

- Local text preset initialises correctly from credentials, and from env via the `_init`
  auto-detect branch (asserting `client.baseURL`, `model`, and the sentinel API key).
- `max_tokens` is sent first for local presets; `max_completion_tokens` is still sent first for
  OpenAI. Both directions asserted, so neither regresses.
- `generateImage` dispatch order with a local backend configured, and with local plus cloud keys.
- `generateVisualAssets` does not fall back to gradients when only a local backend is configured.
- ComfyUI: token substitution produces a valid patched graph with correct types, and the
  submit -> poll -> fetch sequence issues the expected requests in order.
- SD WebUI: request payload shape, and base64 (with and without a data-URI prefix) written to disk.
- `openai-compat` image adapter handles both `b64_json` and `url` responses.
- Local TTS is chosen ahead of ElevenLabs/OpenAI/Gemini when configured, and falls through on error.
- Each probe function parses its server's real response shape and returns the discovered models.
- `describeProbeError` returns actionable text for `ECONNREFUSED`, timeouts, and 404s.
- `getMissingCredentials()` accepts a key-less local configuration.

## Documentation

- `README.md` — a "Using locally hosted models" section: supported runtimes, the setup flow, and
  the fact that local text can be combined with cloud media and vice versa.
- `.env.example` — the full `LOCAL_*` block, commented out like every other provider block.
- `config/credentials.example.json` — the `localMedia` shape.
- `CHANGELOG.md` — a feature entry.

## Risks

| Risk | Mitigation |
| --- | --- |
| Local generation is far slower than cloud; a ComfyUI job can take minutes | Explicit 300 s default poll cap, overridable; the existing job queue already serialises generation via `MAX_CONCURRENT_JOBS` |
| A user's custom ComfyUI workflow lacks the placeholder tokens | Substitution is a no-op, so the workflow runs with its own baked-in prompt. The wizard warns when no tokens are found in a user-supplied workflow |
| Small local text models return prose where agents expect JSON | Pre-existing condition for all providers; the agents' JSON parsers already fall back to templates. Not addressed here |
| Silently ignored request fields on other local servers | Why `tokenParam` is explicit per preset rather than discovered by retry |
