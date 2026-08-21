# Locally hosted models — implementation report

This fork of [darkzOGx/youtube-automation-agent](https://github.com/darkzOGx/youtube-automation-agent)
adds locally hosted models as first-class providers, so the agent can research,
write, illustrate, and narrate a video without any cloud API key.

This document describes what was added, how it is put together, how to configure
it, and where it stops short. It also records the one deliberate deviation from
upstream, so anyone diffing the two repositories can find out why.

---

## What was added

Three capabilities can now be served from your own hardware, and each is chosen
**independently**:

| Capability | Local backends | Protocol |
| --- | --- | --- |
| **Text** — topics, scripts, metadata | Ollama, LM Studio, or any custom URL (llama.cpp, vLLM, LocalAI, TGI) | OpenAI chat completions (`POST /v1/chat/completions`) |
| **Images** — visuals and thumbnails | Stable Diffusion WebUI (Automatic1111 / Forge / reForge), ComfyUI, or an OpenAI-compatible images server | `POST /sdapi/v1/txt2img`, ComfyUI `/prompt` + `/history`, or `POST /v1/images/generations` |
| **Narration** — voiceover | any server exposing OpenAI-style speech (openedai-speech, Kokoro-FastAPI, LocalAI) | `POST /v1/audio/speech` |

### Mixing local and cloud

Because the three capabilities are resolved separately, every combination is a
supported setup: local text with cloud images, cloud text with local narration,
all-local, all-cloud. Nothing forces a capability to follow the others.

### Fallback behaviour

A configured local backend is **tried first**, then the existing cloud chain
takes over if it fails:

- **Text** — the provider is selected once at construction. A local provider is
  identified by its base URL rather than by an API key, since keyless servers are
  the norm; a sentinel key (`local`) is sent because the `openai` SDK rejects an
  empty one.
- **Images** — `this.localImage` is attempted, then OpenAI, then Gemini, then the
  gradient/placeholder path.
- **Narration** — `this.localTTS` is attempted, then ElevenLabs, then OpenAI,
  then Gemini, then a silent placeholder.

When local is the *only* configured provider for a capability, its real error is
preserved and surfaced instead of being swallowed by a fallback that cannot run.
When nothing can produce media at all, the pipeline writes a `.info` JSON
placeholder rather than failing the run — see
[Known limitations](#known-limitations) and the README section on placeholder
`.info` output.

---

## Architecture

All local logic lives in one module, **`utils/local-providers.js`**. It owns the
runtime/backend registries, URL normalisation, capability probes, config
resolution from credentials and environment, the three image adapters, the
narration adapter, the ComfyUI workflow patcher, and the error-message
translation that turns a bare `ECONNREFUSED` into an actionable hint.

Keeping it in one module means the two setup surfaces (`walkthrough.js` and
`utils/credential-manager.js`), the media pipeline
(`utils/ai-video-generator.js`), the text service (`utils/ai-text-service.js`),
and the readiness gate all resolve local configuration through exactly the same
code, so the wizard cannot promise a backend the pipeline would resolve
differently.

### The injectable `http` seam

Every function that touches the network takes its HTTP client as a trailing
parameter defaulting to `axios`:

```js
async function probeLocalImage(backend, baseURL, http = axios) { … }
async function generateLocalImage(config, prompt, outputPath, http = axios) { … }
async function generateLocalTTS(config, text, outputPath, http = axios) { … }
```

`AIVideoGenerator` threads the same seam through (`this.http = options.http || axios`)
and passes it to each adapter.

This is what makes the feature testable. Every adapter — including the ComfyUI
queue-and-poll loop, its retry path, and its timeout handling — is exercised
against a stub `http` object that returns canned responses. **No test needs a
GPU, a running model server, or any network access**, which is the difference
between local-model support that is covered by CI and local-model support that is
only ever verified by hand on one developer's machine.

---

## Files changed

| File | What it does now |
| --- | --- |
| `utils/local-providers.js` | **New.** All local logic: registries, probes, config resolution, SD WebUI / ComfyUI / OpenAI-compatible image adapters, the narration adapter, the ComfyUI workflow patcher, error translation. |
| `config/comfyui-workflow.default.json` | **New.** Bundled ComfyUI txt2img workflow in API format, with `__PROMPT__`, `__NEGATIVE__`, `__WIDTH__`, `__HEIGHT__`, `__SEED__`, `__CKPT__` substitution tokens. |
| `utils/ai-text-service.js` | Adds `ollama`, `lmstudio`, and `custom` presets to `PROVIDERS`. Local presets are keyed on base URL, not API key, and declare `tokenParam: 'max_tokens'` because local runtimes silently ignore `max_completion_tokens` instead of erroring — which would truncate output. |
| `utils/ai-video-generator.js` | Resolves a local image backend and a local voice server at construction, tries each before the cloud chain, and exposes the injectable `http` client. |
| `walkthrough.js` | Guided setup offers local text, image, and voice servers; probes each one; lists the models actually installed; and counts local backends in the completion capability summary. |
| `utils/credential-manager.js` | The classic `npm run setup` flow gained the same local options and probes, so both setup surfaces agree. |
| `utils/production-readiness-service.js` | Recognises local providers when checking readiness and rejects a `.info` narration result as a blocking failure. |
| `index.js` | Startup capability summary credits configured local image and voice backends. |
| `config/credentials.example.json` | Documents the `localMedia` credentials shape. |
| `.env.example` | Documents every `LOCAL_*` variable and notes which backend each image knob affects. |
| `test.js` | Six new test cases covering the local surface (23 → 29 total). |
| `README.md` | Provider tables, the "Using locally hosted models" section, deployment guidance, precedence rules, and placeholder `.info` output. |

---

## Configuration reference

Either route works for every capability. Files win over environment variables
*within* a capability; see **Precedence** below for the cross-capability rule.

### Credentials

Text lives in `aiProvider`, media in `localMedia` (`config/credentials.json`):

```json
{
  "aiProvider": {
    "provider": "ollama",
    "baseURL": "http://localhost:11434/v1",
    "model": "llama3.3:70b",
    "apiKey": ""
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
      "sampler": "DPM++ 2M",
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

`aiProvider.provider` is one of `ollama`, `lmstudio`, or `custom` for a local
server. `localMedia.image.backend` is one of `sdwebui`, `comfyui`, or
`openai-compat`.

### Environment variables

**Text**

| Variable | Default | Notes |
| --- | --- | --- |
| `LOCAL_AI_BASE_URL` | — | Setting this alone selects a local text provider. Resolves to the `custom` preset. |
| `LOCAL_AI_MODEL` | — | Required in practice; without a model the service raises a "no model selected" error. |
| `LOCAL_AI_API_KEY` | `local` | Sentinel for keyless servers. |

**Images**

| Variable | Default | Applies to |
| --- | --- | --- |
| `LOCAL_IMAGE_BACKEND` | — | `sdwebui`, `comfyui`, or `openai-compat` |
| `LOCAL_IMAGE_BASE_URL` | — | all backends (ComfyUI and SD WebUI take a bare `host:port`, never `/v1`) |
| `LOCAL_IMAGE_MODEL` | — | checkpoint name; **required** by ComfyUI |
| `LOCAL_IMAGE_SIZE` | `1344x768` | all backends |
| `LOCAL_IMAGE_STEPS` | `30` | **SD WebUI only** |
| `LOCAL_IMAGE_CFG_SCALE` | `7` | **SD WebUI only** |
| `LOCAL_IMAGE_SAMPLER` | `DPM++ 2M` | **SD WebUI only** |
| `LOCAL_IMAGE_NEGATIVE_PROMPT` | `''` | SD WebUI and ComfyUI (via `__NEGATIVE__`); ignored by `openai-compat` |
| `LOCAL_IMAGE_TIMEOUT_MS` | `300000` | all backends |
| `COMFYUI_WORKFLOW_PATH` | bundled default | ComfyUI only |

**Narration**

| Variable | Default | Notes |
| --- | --- | --- |
| `LOCAL_TTS_BASE_URL` | — | Setting this alone selects a local voice server. |
| `LOCAL_TTS_MODEL` | `tts-1` | |
| `LOCAL_TTS_VOICE` | `alloy` | |

The narration request timeout is a fixed 120 s constant and is not configurable
by environment variable.

### Default base URLs offered by the wizards

| Server | Default |
| --- | --- |
| Ollama | `http://localhost:11434/v1` |
| LM Studio | `http://localhost:1234/v1` |
| Stable Diffusion WebUI | `http://127.0.0.1:7860` (launch with `--api`) |
| ComfyUI | `http://127.0.0.1:8188` |
| OpenAI-compatible images | `http://127.0.0.1:8080/v1` |
| OpenAI-compatible voice | `http://127.0.0.1:8000/v1` |

### Precedence

Two rules operate at once, and they are both intentional:

- **Text** — credentials beat environment. An `aiProvider` block in
  `config/credentials.json` wins over `LOCAL_AI_BASE_URL` in `.env`.
- **Images and narration** — a configured local backend is tried before *any*
  cloud provider. So `LOCAL_IMAGE_BASE_URL` in `.env` takes effect even when an
  OpenAI key is present in `config/credentials.json`.

Within the media capabilities, credentials still win over environment variables;
the local-before-cloud rule is about ordering the providers, not about which file
supplied the setting.

---

## Testing

The suite grew from **23 to 29** tests (`npm test`), with six cases dedicated to
local behaviour:

| Test | Covers |
| --- | --- |
| Local Provider Registry | URL normalisation and validation, probe error translation, registry shape |
| Local Text Provider | preset selection by base URL, sentinel key, `max_tokens` vs `max_completion_tokens` retry |
| Local Image Backends | SD WebUI and OpenAI-compatible adapters, config resolution from both routes, knob plumbing |
| ComfyUI Backend | workflow token patching, queue-and-poll, retry, timeout, missing-checkpoint error |
| Local Narration | speech adapter, fallback ordering, error preservation when local is the only provider |
| Local Media Setup Surfaces | both wizards driven with a scripted `inquirer`, plus both capability summaries |

Every one of them runs against a stub `http` client. There is **no network
access, no model server, and no GPU** anywhere in the suite, and the interactive
wizard paths are driven by a scripted `inquirer` that fails loudly on an
unscripted prompt rather than returning `undefined`.

`npm run lint` (ESLint) is clean. The feature adds **no npm dependencies** — the
image and narration adapters use the `axios` already in the tree, and local text
reuses the `openai` client with a custom `baseURL`.

---

## Known limitations

Stated plainly, because each one will otherwise look like a bug:

- **ComfyUI ignores `steps` and `cfgScale`.** The bundled workflow carries its
  own literal sampler values (30 steps, CFG 7, `dpmpp_2m`), and the agent only
  substitutes prompt, negative prompt, dimensions, seed, and checkpoint. To
  change sampler settings for ComfyUI, edit the workflow — export your own with
  *Save (API Format)* and point `COMFYUI_WORKFLOW_PATH` at it. `LOCAL_IMAGE_SAMPLER`
  is likewise SD WebUI only.
- **The OpenAI-compatible images endpoint ignores `steps`, `cfgScale`, *and*
  `negativePrompt`.** That request shape has no fields for them; only prompt,
  size, count, and model are sent.
- **Azure Speech can be stored but never narrates.** `generateTTSAudio` in
  `utils/ai-video-generator.js` has no Azure branch, so a stored Azure key
  produces a silent video via the placeholder path. This is pre-existing upstream
  behaviour and was **not** introduced here. This fork stopped the walkthrough's
  completion summary from *counting* Azure as narration, so the wizard no longer
  promises a voiceover it cannot deliver. Two related surfaces are still
  outstanding: the startup capability summary in `index.js` continues to count
  `azureSpeech.subscriptionKey` / `AZURE_SPEECH_KEY` towards `hasTTS`, and both
  it and the fallback warning in `utils/ai-video-generator.js` still name Azure
  Speech as a narration option. The credential fields themselves remain
  unimplemented.
- **The walkthrough's completion summary combines images and narration into one
  row** ("Generate images & voice narration"). A half-configured setup — a local
  image server but no voice server, say — reads as entirely incomplete, with no
  indication of which half is missing.
- **Local image generation is slow** compared with a cloud API, and generation is
  serialised by `MAX_CONCURRENT_JOBS` (default `1`). This is a sensible default
  for one GPU, not a bug.

---

## Deviation from upstream

**One third-party vendor model was removed from the OpenRouter curated model
list.** Upstream ships five curated OpenRouter models; this fork ships four.
The removal is a branding decision in this fork, not a technical one — the
model worked. Anyone wanting it back can add its OpenRouter id to
`PROVIDERS.openrouter.models` in `utils/ai-text-service.js` and to the catalog
assertion in `test.js`; compare against upstream to see which id it was.
The four that remain:

```
openai/gpt-5.6-sol
google/gemini-3.7-flash
moonshotai/kimi-k3
z-ai/glm-5.3
```

This was a deliberate product decision by this fork's owner, not a bug or a
merge artifact. It is a change to the *curated* list only — OpenRouter still
brokers 400+ models, and any of them can be used by entering the model ID
directly. No default was orphaned by the removal: the OpenRouter default is
`openai/gpt-5.6-sol` in `utils/ai-text-service.js` and `google/gemini-3.7-flash`
in the `walkthrough.js` provider guide. The curated-catalog assertion in
`test.js` was updated to match. Related references in the README, the setup
wizard copy, and the changelog were removed in the same pass.

---

## Attribution

Original project: **[darkzOGx/youtube-automation-agent](https://github.com/darkzOGx/youtube-automation-agent)**
by [@darkzOGx](https://github.com/darkzOGx). Locally hosted model support, as
described above, is added work on top of it. Licensed under MIT, the same as
upstream.
