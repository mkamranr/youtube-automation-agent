# Locally Hosted Models Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the agent generate text, images, and narration with locally hosted models, selectable during setup, mixable per capability with cloud providers.

**Architecture:** One new module, `utils/local-providers.js`, owns the local runtime registry, health/model-discovery probes, and the image and narration adapters. Existing services gain thin integration points: three `local: true` entries in the `PROVIDERS` registry, one branch each in `generateImage()` and `generateTTSAudio()`, and one shared wizard flow in both setup surfaces. Every network-touching function takes an injectable `http` client so ComfyUI's async job protocol is testable without a GPU.

**Tech Stack:** Node.js >= 18, CommonJS, `axios` (already a dependency), `openai` SDK (already a dependency, used only for the OpenAI-compatible chat path), `inquirer` v8 for wizards, `chalk` v4 for output. Tests are the bespoke runner in `test.js` — no jest, no nock, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-08-21-locally-hosted-models-design.md`

## Global Constraints

- No new npm dependencies. Local HTTP work uses `axios`; local image/narration adapters must not import the `openai` SDK.
- CommonJS only (`require` / `module.exports`), 2-space indent, matching surrounding style.
- ESLint must stay clean: `npm run lint`. Only the globals declared in `eslint.config.js` are available — `URL`, `Buffer`, `setTimeout`, `process`, `require`, `module`, `console` are allowed; **`URLSearchParams` is not**, so build query strings with `encodeURIComponent`.
- Every network-touching function takes `http` as its last parameter, defaulting to `axios`. No test may require a running local server.
- Local text base URLs are user-supplied and stored normalized (no trailing slash).
- The sentinel API key for keyless local servers is the exact string `'local'` — the `openai` SDK rejects an empty `apiKey`.
- Default local image size is `1344x768` (SDXL-native 16:9). Default ComfyUI poll timeout is `300000` ms; poll interval `1500` ms.
- Cloud provider behaviour must not change. `tokenParam` is absent on every cloud preset and defaults to `max_completion_tokens`.
- Run the full suite with `npm test` at the end of every task. It must stay green.

---

### Task 1: Local provider registry and probes

**Files:**
- Create: `utils/local-providers.js`
- Modify: `test.js` (register one new test in the `tests` array in `runAllTests`, add one method)

**Interfaces:**
- Consumes: nothing (this is the foundation task).
- Produces:
  - `LOCAL_TEXT_RUNTIMES` — object keyed `ollama` | `lmstudio` | `custom`, each `{label, defaultBaseURL, setupUrl, docs}`
  - `LOCAL_IMAGE_BACKENDS` — object keyed `sdwebui` | `comfyui` | `openai-compat`, each `{label, defaultBaseURL, setupUrl, docs}`
  - `DEFAULT_LOCAL_TEXT_API_KEY: 'local'`
  - `normalizeBaseURL(baseURL) -> string | null`
  - `isValidBaseURL(baseURL) -> boolean`
  - `describeProbeError(error, target) -> string`
  - `probeLocalText(baseURL, apiKey, http) -> Promise<{ok, models: string[], error: string|null}>`
  - `probeLocalImage(backend, baseURL, http) -> Promise<{ok, models: string[], error: string|null}>`
  - `probeLocalTTS(baseURL, http) -> Promise<{ok, models: string[], error: string|null}>`

- [ ] **Step 1: Write the failing test**

Add this method to the `SystemTest` class in `test.js` (put it just before `testLogger`):

```js
  async testLocalProviderRegistry() {
    const {
      LOCAL_TEXT_RUNTIMES,
      LOCAL_IMAGE_BACKENDS,
      normalizeBaseURL,
      isValidBaseURL,
      describeProbeError,
      probeLocalText,
      probeLocalImage,
      probeLocalTTS
    } = require('./utils/local-providers');

    // Registries must be complete — the wizards render straight from them
    for (const [id, runtime] of Object.entries(LOCAL_TEXT_RUNTIMES)) {
      for (const field of ['label', 'setupUrl', 'docs']) {
        if (!runtime[field]) throw new Error(`Local text runtime "${id}" is missing "${field}"`);
      }
    }
    if (!LOCAL_TEXT_RUNTIMES.ollama.defaultBaseURL.includes('11434')) {
      throw new Error('Ollama preset must default to port 11434');
    }
    if (!LOCAL_TEXT_RUNTIMES.lmstudio.defaultBaseURL.includes('1234')) {
      throw new Error('LM Studio preset must default to port 1234');
    }
    if (LOCAL_TEXT_RUNTIMES.custom.defaultBaseURL !== null) {
      throw new Error('The custom runtime must not presume a base URL');
    }
    for (const id of ['sdwebui', 'comfyui', 'openai-compat']) {
      if (!LOCAL_IMAGE_BACKENDS[id]) throw new Error(`Image backend "${id}" is missing from the registry`);
    }

    // URL handling
    if (normalizeBaseURL('http://localhost:11434/v1/') !== 'http://localhost:11434/v1') {
      throw new Error('normalizeBaseURL must strip trailing slashes');
    }
    if (normalizeBaseURL('   ') !== null) throw new Error('Blank base URLs must normalize to null');
    if (isValidBaseURL('not a url') || isValidBaseURL('ftp://host/x')) {
      throw new Error('isValidBaseURL must reject non-http(s) input');
    }
    if (!isValidBaseURL('http://127.0.0.1:7860')) throw new Error('A plain http URL must validate');

    // Error messages must be actionable, not raw stack text
    const refused = describeProbeError({ code: 'ECONNREFUSED' }, 'Ollama');
    if (!/Ollama/.test(refused) || !/listening/i.test(refused)) {
      throw new Error('ECONNREFUSED must produce an actionable message naming the target');
    }
    if (!/base URL/i.test(describeProbeError({ response: { status: 404 } }, 'the server'))) {
      throw new Error('A 404 must hint at the base URL');
    }
    const slow = describeProbeError({ code: 'ETIMEDOUT' }, 'ComfyUI');
    if (!/respond in time/i.test(slow) || !/ComfyUI/.test(slow)) {
      throw new Error('A timeout must explain that the server may still be loading a model');
    }
    if (!/unauthorized/i.test(describeProbeError({ response: { status: 401 } }, 'the server'))) {
      throw new Error('A 401 must mention authorization');
    }

    // Probes parse each server's real response shape, through the injected client
    const requested = [];
    const textHttp = {
      get: async (url, config) => {
        requested.push({ url, config });
        return { data: { data: [{ id: 'llama3.3:70b' }, { id: 'qwen3:8b' }] } };
      }
    };
    const text = await probeLocalText('http://localhost:11434/v1/', 'tok', textHttp);
    if (!text.ok || text.models.length !== 2 || text.models[0] !== 'llama3.3:70b') {
      throw new Error('probeLocalText did not return the discovered models');
    }
    if (requested[0].url !== 'http://localhost:11434/v1/models') {
      throw new Error(`probeLocalText requested the wrong path: ${requested[0].url}`);
    }
    if (requested[0].config.headers.Authorization !== 'Bearer tok') {
      throw new Error('probeLocalText must send the optional bearer token');
    }

    const sdHttp = { get: async () => ({ data: [{ title: 'sd_xl_base_1.0.safetensors [abc]' }] }) };
    const sd = await probeLocalImage('sdwebui', 'http://127.0.0.1:7860', sdHttp);
    if (!sd.ok || sd.models[0] !== 'sd_xl_base_1.0.safetensors [abc]') {
      throw new Error('probeLocalImage did not parse the SD WebUI model list');
    }

    const comfyHttp = {
      get: async () => ({
        data: { CheckpointLoaderSimple: { input: { required: { ckpt_name: [['sdxl.safetensors']] } } } }
      })
    };
    const comfy = await probeLocalImage('comfyui', 'http://127.0.0.1:8188', comfyHttp);
    if (!comfy.ok || comfy.models[0] !== 'sdxl.safetensors') {
      throw new Error('probeLocalImage did not parse the ComfyUI checkpoint list');
    }

    const ttsHttp = { get: async () => ({ data: { data: [{ id: 'tts-1' }] } }) };
    const tts = await probeLocalTTS('http://127.0.0.1:8000/v1', ttsHttp);
    if (!tts.ok || tts.models[0] !== 'tts-1') {
      throw new Error('probeLocalTTS did not return the discovered voices/models');
    }

    // A failed probe reports, never throws
    const brokenHttp = { get: async () => { const e = new Error('nope'); e.code = 'ECONNREFUSED'; throw e; } };
    const broken = await probeLocalText('http://localhost:9', '', brokenHttp);
    if (broken.ok || !broken.error) throw new Error('A failed probe must return ok:false with an error message');

    const missing = await probeLocalText('', '', textHttp);
    if (missing.ok || !/base URL/i.test(missing.error)) {
      throw new Error('An empty base URL must be reported as a missing base URL');
    }

    this.logger.info('Local provider registry test completed successfully');
  }
```

Register it in the `tests` array in `runAllTests`, immediately after the `Gemini Media Provider Selection` entry:

```js
      { name: 'Local Provider Registry', test: () => this.testLocalProviderRegistry() },
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node test.js 2>&1 | grep -A3 "Local Provider Registry"`
Expected: FAIL with `Cannot find module './utils/local-providers'`

- [ ] **Step 3: Write minimal implementation**

Create `utils/local-providers.js`:

```js
const axios = require('axios');

// Locally hosted text runtimes. All three speak the OpenAI chat-completions API,
// so they differ only in where they listen and how the user installs them.
const LOCAL_TEXT_RUNTIMES = {
  ollama: {
    label: 'Ollama — simplest local runner, one command per model',
    defaultBaseURL: 'http://localhost:11434/v1',
    setupUrl: 'https://ollama.com/download',
    docs: 'Install Ollama, then pull a model: ollama pull llama3.3'
  },
  lmstudio: {
    label: 'LM Studio — desktop app with a built-in model browser',
    defaultBaseURL: 'http://localhost:1234/v1',
    setupUrl: 'https://lmstudio.ai',
    docs: 'Load a model in LM Studio, then start its local server'
  },
  custom: {
    // No default port: llama.cpp, vLLM, LocalAI and TGI all pick different ones.
    label: 'Custom OpenAI-compatible server (llama.cpp, vLLM, LocalAI, TGI)',
    defaultBaseURL: null,
    setupUrl: 'https://github.com/ggml-org/llama.cpp',
    docs: 'Any server exposing POST /v1/chat/completions and GET /v1/models'
  }
};

const LOCAL_IMAGE_BACKENDS = {
  sdwebui: {
    label: 'Stable Diffusion WebUI (Automatic1111 / Forge / reForge)',
    defaultBaseURL: 'http://127.0.0.1:7860',
    setupUrl: 'https://github.com/AUTOMATIC1111/stable-diffusion-webui',
    docs: 'Launch the WebUI with --api so /sdapi/v1/txt2img is reachable'
  },
  comfyui: {
    label: 'ComfyUI — node-graph workflows',
    defaultBaseURL: 'http://127.0.0.1:8188',
    setupUrl: 'https://github.com/comfyanonymous/ComfyUI',
    docs: 'Start ComfyUI; the agent submits a bundled txt2img workflow'
  },
  'openai-compat': {
    label: 'OpenAI-compatible images endpoint (LocalAI, openedai-images)',
    defaultBaseURL: 'http://127.0.0.1:8080/v1',
    setupUrl: 'https://localai.io',
    docs: 'Any server exposing POST /v1/images/generations'
  }
};

// The openai SDK rejects an empty apiKey, and keyless local servers ignore
// whatever is sent, so a sentinel keeps both happy.
const DEFAULT_LOCAL_TEXT_API_KEY = 'local';
const PROBE_TIMEOUT_MS = 10000;

function normalizeBaseURL(baseURL) {
  if (typeof baseURL !== 'string') return null;
  const trimmed = baseURL.trim().replace(/\/+$/, '');
  return trimmed || null;
}

function isValidBaseURL(baseURL) {
  const normalized = normalizeBaseURL(baseURL);
  if (!normalized) return false;
  try {
    const url = new URL(normalized);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch (error) {
    return false;
  }
}

// Local setups fail in a handful of predictable ways. Name the likely cause
// instead of surfacing a raw socket error to someone following a wizard.
function describeProbeError(error, target = 'the local server') {
  const code = error && (error.code || (error.cause && error.cause.code));
  const status = error && error.response && error.response.status;
  const message = (error && error.message) || '';

  if (code === 'ECONNREFUSED') {
    return `Nothing is listening on that address. Is ${target} running?`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return 'That hostname could not be resolved. Check the address for typos.';
  }
  if (code === 'ETIMEDOUT' || code === 'ECONNABORTED' || /timeout/i.test(message)) {
    return `${target} did not respond in time. It may still be loading a model.`;
  }
  if (status === 404) {
    return 'The server answered, but that API path is missing. Check the base URL — text servers usually end in /v1.';
  }
  if (status === 401 || status === 403) {
    return 'The server rejected the request as unauthorized. Supply an API token if yours requires one.';
  }
  return message || 'Unknown error';
}

function listOpenAIModelIds(payload) {
  const entries = (payload && payload.data) || [];
  return entries.map(entry => entry && entry.id).filter(Boolean);
}

async function probeOpenAIModels(baseURL, apiKey, http, target) {
  const normalized = normalizeBaseURL(baseURL);
  if (!normalized) return { ok: false, models: [], error: 'A base URL is required' };

  try {
    const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
    const response = await http.get(`${normalized}/models`, { headers, timeout: PROBE_TIMEOUT_MS });
    return { ok: true, models: listOpenAIModelIds(response.data), error: null };
  } catch (error) {
    return { ok: false, models: [], error: describeProbeError(error, target) };
  }
}

async function probeLocalText(baseURL, apiKey, http = axios) {
  return probeOpenAIModels(baseURL, apiKey, http, 'the local model server');
}

async function probeLocalTTS(baseURL, http = axios) {
  return probeOpenAIModels(baseURL, '', http, 'the local narration server');
}

async function probeLocalImage(backend, baseURL, http = axios) {
  const normalized = normalizeBaseURL(baseURL);
  if (!normalized) return { ok: false, models: [], error: 'A base URL is required' };

  const preset = LOCAL_IMAGE_BACKENDS[backend];
  if (!preset) return { ok: false, models: [], error: `Unknown image backend "${backend}"` };

  try {
    if (backend === 'sdwebui') {
      const response = await http.get(`${normalized}/sdapi/v1/sd-models`, { timeout: PROBE_TIMEOUT_MS });
      const models = (response.data || [])
        .map(entry => entry && (entry.title || entry.model_name))
        .filter(Boolean);
      return { ok: true, models, error: null };
    }

    if (backend === 'comfyui') {
      const response = await http.get(`${normalized}/object_info/CheckpointLoaderSimple`, { timeout: PROBE_TIMEOUT_MS });
      const info = response.data && response.data.CheckpointLoaderSimple;
      const required = info && info.input && info.input.required;
      const names = required && required.ckpt_name && required.ckpt_name[0];
      return { ok: true, models: Array.isArray(names) ? names : [], error: null };
    }

    const response = await http.get(`${normalized}/models`, { timeout: PROBE_TIMEOUT_MS });
    return { ok: true, models: listOpenAIModelIds(response.data), error: null };
  } catch (error) {
    return { ok: false, models: [], error: describeProbeError(error, preset.label) };
  }
}

module.exports = {
  LOCAL_TEXT_RUNTIMES,
  LOCAL_IMAGE_BACKENDS,
  DEFAULT_LOCAL_TEXT_API_KEY,
  normalizeBaseURL,
  isValidBaseURL,
  describeProbeError,
  probeLocalText,
  probeLocalImage,
  probeLocalTTS
};
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node test.js 2>&1 | grep -E "Local Provider Registry|Tests passed|Tests failed"`
Expected: `✅ Local Provider Registry - PASSED`, and no new failures.

Run: `npm run lint`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add utils/local-providers.js test.js
git commit -m "feat: add local provider registry and health probes"
```

---

### Task 2: Local text generation

**Files:**
- Modify: `utils/ai-text-service.js` (`PROVIDERS`, `_init`, `_initOpenAICompatible`, `generateText`)
- Modify: `test.js` (one new test, registered in `runAllTests`)

**Interfaces:**
- Consumes: `LOCAL_TEXT_RUNTIMES`, `DEFAULT_LOCAL_TEXT_API_KEY`, `normalizeBaseURL` from Task 1.
- Produces:
  - `PROVIDERS.ollama` / `.lmstudio` / `.custom`, each `{name, local: true, baseURL: null, defaultBaseURL, defaultModel: null, models: [], envKey: 'LOCAL_AI_BASE_URL', apiKeyEnvKey: 'LOCAL_AI_API_KEY', tokenParam: 'max_tokens'}`
  - `AITextService` instance fields `tokenParam` and `baseURL`
  - `_initOpenAICompatible(preset, apiKey, model, baseURL)` — fourth argument overrides `preset.baseURL`

- [ ] **Step 1: Write the failing test**

Add to `test.js`, after `testLocalProviderRegistry`:

```js
  async testLocalTextProvider() {
    const { AITextService, PROVIDERS } = require('./utils/ai-text-service');

    for (const id of ['ollama', 'lmstudio', 'custom']) {
      const preset = PROVIDERS[id];
      if (!preset) throw new Error(`PROVIDERS is missing the local preset "${id}"`);
      if (!preset.local) throw new Error(`Preset "${id}" must be flagged local`);
      if (preset.envKey !== 'LOCAL_AI_BASE_URL') {
        throw new Error(`Local preset "${id}" must signal itself through LOCAL_AI_BASE_URL`);
      }
      if (preset.tokenParam !== 'max_tokens') {
        throw new Error(`Local preset "${id}" must send the legacy max_tokens spelling`);
      }
      if (JSON.stringify(preset.models) !== '[]') {
        throw new Error(`Local preset "${id}" must not carry a static model list`);
      }
    }

    const envKeys = [
      ...Object.values(PROVIDERS).map(p => p.envKey),
      'LOCAL_AI_MODEL', 'LOCAL_AI_API_KEY', 'GEMINI_API_KEY'
    ];
    const savedEnv = {};
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    try {
      // Configured through credentials
      const service = new AITextService({
        aiProvider: { provider: 'ollama', baseURL: 'http://localhost:11434/v1/', model: 'llama3.3:70b' }
      });
      if (!service.isAvailable()) throw new Error('A local provider with a base URL must be available');
      if (service.model !== 'llama3.3:70b') throw new Error('The selected local model was not applied');
      if (String(service.baseURL) !== 'http://localhost:11434/v1') {
        throw new Error(`Local base URL was not normalized: ${service.baseURL}`);
      }
      if (service.client.apiKey !== 'local') {
        throw new Error('A keyless local server must receive the sentinel API key');
      }

      // Local servers ignore unknown fields rather than 400ing, so the legacy
      // spelling must go out first or every generation silently truncates.
      const calls = [];
      service.client.chat.completions.create = async (params) => {
        calls.push(params);
        return { choices: [{ message: { content: 'local-ok' } }] };
      };
      const result = await service.generateText('hello', { maxTokens: 256 });
      if (result !== 'local-ok') throw new Error('Local generation did not return content');
      if (calls[0].max_tokens !== 256) throw new Error('Local providers must receive max_tokens');
      if (calls[0].max_completion_tokens !== undefined) {
        throw new Error('Local providers must not receive max_completion_tokens first');
      }

      // Falls back to the modern spelling if a local server rejects the legacy one
      let attempt = 0;
      service.client.chat.completions.create = async (params) => {
        attempt++;
        if (attempt === 1) {
          const err = new Error("Unsupported parameter: 'max_tokens' is not supported with this model.");
          err.status = 400;
          throw err;
        }
        if (params.max_completion_tokens === undefined) {
          throw new Error('Retry must use max_completion_tokens');
        }
        return { choices: [{ message: { content: 'retry-ok' } }] };
      };
      if (await service.generateText('hello') !== 'retry-ok') {
        throw new Error('Local provider did not retry with the modern token parameter');
      }

      // A custom preset with no base URL anywhere must not come up configured
      const unconfigured = new AITextService({ aiProvider: { provider: 'custom', model: 'x' } });
      if (unconfigured.isAvailable()) {
        throw new Error('A custom local provider without a base URL must not be available');
      }

      // Configured through the environment: resolves to the custom preset, since
      // all three local presets share LOCAL_AI_BASE_URL
      process.env.LOCAL_AI_BASE_URL = 'http://192.168.1.50:8000/v1';
      process.env.LOCAL_AI_MODEL = 'mistral-small';
      const fromEnv = new AITextService({});
      if (!fromEnv.isAvailable()) throw new Error('LOCAL_AI_BASE_URL must configure a local provider');
      if (fromEnv.model !== 'mistral-small') throw new Error('LOCAL_AI_MODEL was not applied');
      if (fromEnv.providerName !== PROVIDERS.custom.name) {
        throw new Error(`Env-based local config must resolve to the custom preset, got ${fromEnv.providerName}`);
      }

      // An explicit local server wins over a stray cloud key in the environment
      process.env.OPENAI_API_KEY = 'sk-should-not-win';
      const localFirst = new AITextService({});
      if (localFirst.providerName !== PROVIDERS.custom.name) {
        throw new Error('An explicitly configured local server must take precedence over cloud env keys');
      }
      delete process.env.OPENAI_API_KEY;

      // Generating without a chosen model must explain itself, not fail deep in the SDK
      delete process.env.LOCAL_AI_MODEL;
      const noModel = new AITextService({});
      let explained = false;
      try {
        await noModel.generateText('hello');
      } catch (error) {
        explained = /model/i.test(error.message);
      }
      if (!explained) throw new Error('A missing local model must produce a descriptive error');
    } finally {
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }

    this.logger.info('Local text provider test completed successfully');
  }
```

Register in `runAllTests` after the `Local Provider Registry` entry:

```js
      { name: 'Local Text Provider', test: () => this.testLocalTextProvider() },
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node test.js 2>&1 | grep -A3 "Local Text Provider"`
Expected: FAIL with `PROVIDERS is missing the local preset "ollama"`

- [ ] **Step 3: Write minimal implementation**

In `utils/ai-text-service.js`, add the import below the existing requires:

```js
const {
  LOCAL_TEXT_RUNTIMES,
  DEFAULT_LOCAL_TEXT_API_KEY,
  normalizeBaseURL
} = require('./local-providers');
```

Append these three entries inside the `PROVIDERS` object, after `glm`:

```js
  ollama: {
    name: 'Ollama (local)',
    local: true,
    baseURL: null,
    defaultBaseURL: LOCAL_TEXT_RUNTIMES.ollama.defaultBaseURL,
    defaultModel: null,
    models: [],
    envKey: 'LOCAL_AI_BASE_URL',
    apiKeyEnvKey: 'LOCAL_AI_API_KEY',
    // Ollama and llama.cpp ignore unknown request fields instead of returning a
    // 400, so the retry-on-error path never fires — send the spelling they know.
    tokenParam: 'max_tokens',
  },
  lmstudio: {
    name: 'LM Studio (local)',
    local: true,
    baseURL: null,
    defaultBaseURL: LOCAL_TEXT_RUNTIMES.lmstudio.defaultBaseURL,
    defaultModel: null,
    models: [],
    envKey: 'LOCAL_AI_BASE_URL',
    apiKeyEnvKey: 'LOCAL_AI_API_KEY',
    tokenParam: 'max_tokens',
  },
  custom: {
    name: 'Local model server',
    local: true,
    baseURL: null,
    defaultBaseURL: LOCAL_TEXT_RUNTIMES.custom.defaultBaseURL,
    defaultModel: null,
    models: [],
    envKey: 'LOCAL_AI_BASE_URL',
    apiKeyEnvKey: 'LOCAL_AI_API_KEY',
    tokenParam: 'max_tokens',
  },
```

Add `this.tokenParam = null;` and `this.baseURL = null;` to the constructor beside `this.providerName = null;`.

Replace `_init` with:

```js
  _init(credentials) {
    const provider = credentials.aiProvider?.provider;
    const apiKey = credentials.aiProvider?.apiKey;
    const model = credentials.aiProvider?.model;
    const baseURL = credentials.aiProvider?.baseURL;

    // A local provider is identified by its base URL, not by a key
    if (provider && PROVIDERS[provider]?.local) {
      const preset = PROVIDERS[provider];
      const resolved = normalizeBaseURL(baseURL) || preset.defaultBaseURL;
      if (resolved) {
        return this._initOpenAICompatible(
          preset,
          apiKey || DEFAULT_LOCAL_TEXT_API_KEY,
          model,
          resolved
        );
      }
    }

    if (provider && PROVIDERS[provider] && apiKey) {
      return this._initOpenAICompatible(PROVIDERS[provider], apiKey, model);
    }

    // Local server configured by environment. All three local presets share
    // LOCAL_AI_BASE_URL, so this resolves to `custom` rather than depending on
    // object iteration order and mislabelling, say, LM Studio as Ollama.
    const localEnvURL = normalizeBaseURL(process.env[PROVIDERS.custom.envKey]);
    if (localEnvURL) {
      return this._initOpenAICompatible(
        PROVIDERS.custom,
        process.env[PROVIDERS.custom.apiKeyEnvKey] || DEFAULT_LOCAL_TEXT_API_KEY,
        process.env.LOCAL_AI_MODEL,
        localEnvURL
      );
    }

    for (const [, preset] of Object.entries(PROVIDERS)) {
      if (preset.local) continue;
      const key = process.env[preset.envKey];
      if (key) {
        return this._initOpenAICompatible(preset, key);
      }
    }

    const geminiKey = credentials.gemini?.apiKey || process.env.GEMINI_API_KEY;
    if (geminiKey) {
      return this._initGemini(geminiKey, credentials.gemini?.model);
    }

    this.logger.warn('No AI text provider configured — text generation unavailable');
  }
```

Replace `_initOpenAICompatible` with:

```js
  _initOpenAICompatible(preset, apiKey, model, baseURL) {
    const resolvedBaseURL = baseURL || preset.baseURL;
    this.client = new OpenAI({ apiKey, baseURL: resolvedBaseURL });
    this.model = model || preset.defaultModel;
    this.providerName = preset.name;
    this.tokenParam = preset.tokenParam || 'max_completion_tokens';
    this.baseURL = resolvedBaseURL;
    this.logger.info(`${preset.name} initialized (model: ${this.model || 'server default'})`);
  }
```

In `generateText`, replace the OpenAI-compatible request block (everything from `const params = {` through the closing of its `try/catch`) with:

```js
    if (!model) {
      throw new Error(
        `${this.providerName} has no model selected. Pick one with: npm run walkthrough (or set LOCAL_AI_MODEL).`
      );
    }

    const params = {
      model,
      messages: [{ role: 'user', content: prompt }],
      temperature,
    };

    // Cloud gpt-5.x models require max_completion_tokens; local runtimes only
    // know max_tokens and ignore the modern spelling instead of erroring, which
    // would silently truncate output. Each preset declares which to send first.
    const primaryParam = this.tokenParam || 'max_completion_tokens';
    const fallbackParam = primaryParam === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens';

    try {
      const response = await this.client.chat.completions.create({
        ...params,
        [primaryParam]: maxTokens,
      });
      return this._extractContent(response);
    } catch (error) {
      if (
        error &&
        error.status === 400 &&
        /max(_completion)?_tokens/i.test(error.message || '')
      ) {
        const response = await this.client.chat.completions.create({
          ...params,
          [fallbackParam]: maxTokens,
        });
        return this._extractContent(response);
      }
      throw error;
    }
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node test.js 2>&1 | grep -E "Local Text Provider|AI Text Service Token|Multi-Provider Credential|Tests passed|Tests failed"`
Expected: `Local Text Provider - PASSED`, and `AI Text Service Token Compatibility` still PASSED (cloud behaviour unchanged).

Run: `npm run lint`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add utils/ai-text-service.js test.js
git commit -m "feat: generate text with locally hosted OpenAI-compatible models"
```

---

### Task 3: Recognize a key-less local provider as configured

**Files:**
- Modify: `utils/credential-manager.js` (`hasAITextProvider`, `getMissingCredentials`)
- Modify: `test.js` (`testCredentialValidation`)

**Interfaces:**
- Consumes: `PROVIDERS` local entries from Task 2.
- Produces: `hasAITextProvider()` returns true for `{aiProvider: {provider: <local>, baseURL}}` with no `apiKey`.

- [ ] **Step 1: Write the failing test**

In `test.js`, inside `testCredentialValidation`'s `try` block, after the OpenRouter assertion, add:

```js
      // A local server is configured by URL and needs no API key at all
      manager.credentials = {
        youtube: { client_id: 'x' },
        aiProvider: { provider: 'ollama', baseURL: 'http://localhost:11434/v1', model: 'llama3.3' }
      };
      if (manager.getMissingCredentials().length !== 0) {
        throw new Error('A key-less local provider was incorrectly reported as missing credentials');
      }

      // ...but a local provider with no base URL is genuinely unconfigured
      manager.credentials = { youtube: { client_id: 'x' }, aiProvider: { provider: 'custom' } };
      if (manager.getMissingCredentials().length !== 1) {
        throw new Error('A local provider without a base URL must count as missing');
      }
```

Also extend that test's isolation list so a developer's own local server cannot mask the result. Replace its `envKeys` line with:

```js
    const envKeys = [
      ...Object.values(PROVIDERS).map(p => p.envKey),
      'LOCAL_AI_MODEL', 'LOCAL_AI_API_KEY', 'GEMINI_API_KEY'
    ];
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node test.js 2>&1 | grep -A3 "Multi-Provider Credential Validation"`
Expected: FAIL with `A key-less local provider was incorrectly reported as missing credentials`

- [ ] **Step 3: Write minimal implementation**

In `utils/credential-manager.js`, replace `hasAITextProvider`:

```js
  hasAITextProvider() {
    const aiProvider = this.credentials.aiProvider;

    // Local servers are identified by their base URL — there is no key to check
    if (aiProvider?.provider && PROVIDERS[aiProvider.provider]?.local && aiProvider.baseURL) {
      return true;
    }

    if (this.credentials.openai?.apiKey || this.credentials.gemini?.apiKey || aiProvider?.apiKey) {
      return true;
    }

    // Environment-variable based configuration (see utils/ai-text-service.js).
    // The local presets' envKey is LOCAL_AI_BASE_URL, so this covers them too.
    const envKeys = [...Object.values(PROVIDERS).map(p => p.envKey), 'GEMINI_API_KEY'];
    return envKeys.some(key => process.env[key]);
  }
```

In `getMissingCredentials`, replace the provider message:

```js
      missing.push('an AI provider (OpenAI, Gemini, OpenRouter, Kimi, MiMo, GLM, or a local model server)');
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node test.js 2>&1 | grep -E "Multi-Provider Credential Validation|Tests passed|Tests failed"`
Expected: PASSED, suite green.

- [ ] **Step 5: Commit**

```bash
git add utils/credential-manager.js test.js
git commit -m "feat: treat a key-less local model server as a configured provider"
```

---

### Task 4: SD WebUI and OpenAI-compatible image backends

**Files:**
- Modify: `utils/local-providers.js` (config resolution + two adapters + dispatcher)
- Modify: `utils/ai-video-generator.js` (constructor, `generateVisualAssets`, `generateImage`)
- Modify: `test.js` (one new test; extend `testGeminiMediaProvider` env isolation)

**Interfaces:**
- Consumes: `LOCAL_IMAGE_BACKENDS`, `normalizeBaseURL` from Task 1.
- Produces:
  - `resolveLocalImageConfig(credentials) -> config | null` where config is `{backend, baseURL, model, width, height, steps, cfgScale, negativePrompt, sampler, workflowPath, timeoutMs}`
  - `generateLocalImage(config, prompt, outputPath, http) -> Promise<string>` (dispatcher; the `comfyui` branch lands in Task 5)
  - `writeBase64Image(encoded, outputPath) -> Promise<void>`
  - `downloadToFile(url, outputPath, http) -> Promise<void>` (module-internal; Task 5 reuses it)
  - `AIVideoGenerator` gains `constructor(credentials, options = {})` with `options.http`, plus fields `localImage` and `http`

**Note on the spec:** the design said this adapter would reuse the `openai` SDK against a local base URL. It is implemented with `axios` instead, so that every local adapter shares the one injectable `http` seam and stays testable without the SDK's client construction. The request payload and the `b64_json`-or-`url` response handling are unchanged.

- [ ] **Step 1: Write the failing test**

Add to `test.js` after `testLocalTextProvider`:

```js
  async testLocalImageBackends() {
    const fs = require('fs').promises;
    const os = require('os');
    const { resolveLocalImageConfig, generateLocalImage } = require('./utils/local-providers');
    const { AIVideoGenerator } = require('./utils/ai-video-generator');

    const envKeys = [
      'LOCAL_IMAGE_BACKEND', 'LOCAL_IMAGE_BASE_URL', 'LOCAL_IMAGE_MODEL', 'LOCAL_IMAGE_SIZE',
      'LOCAL_IMAGE_STEPS', 'LOCAL_IMAGE_CFG_SCALE', 'LOCAL_IMAGE_NEGATIVE_PROMPT',
      'LOCAL_TTS_BASE_URL', 'OPENAI_API_KEY', 'GEMINI_API_KEY'
    ];
    const savedEnv = {};
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lumen-local-image-'));

    try {
      // Nothing configured -> no local backend
      if (resolveLocalImageConfig({}) !== null) {
        throw new Error('resolveLocalImageConfig must return null when nothing is configured');
      }

      // Credentials win, defaults fill the gaps
      const fromCreds = resolveLocalImageConfig({
        localMedia: { image: { backend: 'sdwebui', baseURL: 'http://127.0.0.1:7860/', model: 'sdxl.safetensors' } }
      });
      if (fromCreds.baseURL !== 'http://127.0.0.1:7860') throw new Error('Image base URL was not normalized');
      if (fromCreds.width !== 1344 || fromCreds.height !== 768) {
        throw new Error(`Default local image size must be 1344x768, got ${fromCreds.width}x${fromCreds.height}`);
      }
      if (fromCreds.steps !== 30) throw new Error('Default step count must be 30');

      // Environment fallback, including WIDTHxHEIGHT parsing
      process.env.LOCAL_IMAGE_BACKEND = 'comfyui';
      process.env.LOCAL_IMAGE_BASE_URL = 'http://127.0.0.1:8188';
      process.env.LOCAL_IMAGE_SIZE = '1024x1024';
      const fromEnv = resolveLocalImageConfig({});
      if (fromEnv.backend !== 'comfyui') throw new Error('LOCAL_IMAGE_BACKEND was not applied');
      if (fromEnv.width !== 1024 || fromEnv.height !== 1024) throw new Error('LOCAL_IMAGE_SIZE was not parsed');
      for (const key of ['LOCAL_IMAGE_BACKEND', 'LOCAL_IMAGE_BASE_URL', 'LOCAL_IMAGE_SIZE']) {
        delete process.env[key];
      }

      // An unknown backend name must not produce a half-configured object
      if (resolveLocalImageConfig({ localMedia: { image: { backend: 'nope', baseURL: 'http://x:1' } } }) !== null) {
        throw new Error('An unknown backend must resolve to null');
      }

      // SD WebUI adapter: payload shape and base64 handling
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
        'base64'
      );
      const posted = [];
      const sdHttp = {
        post: async (url, payload, config) => {
          posted.push({ url, payload, config });
          return { data: { images: [`data:image/png;base64,${png.toString('base64')}`] } };
        }
      };
      const sdConfig = resolveLocalImageConfig({
        localMedia: {
          image: {
            backend: 'sdwebui', baseURL: 'http://127.0.0.1:7860',
            model: 'sdxl.safetensors', negativePrompt: 'blurry', steps: 25, cfgScale: 6
          }
        }
      });
      const sdOut = path.join(tempDir, 'sd.png');
      await generateLocalImage(sdConfig, 'a red circle', sdOut, sdHttp);
      if (posted[0].url !== 'http://127.0.0.1:7860/sdapi/v1/txt2img') {
        throw new Error(`SD WebUI adapter posted to the wrong path: ${posted[0].url}`);
      }
      if (posted[0].payload.negative_prompt !== 'blurry') throw new Error('negative_prompt was not sent');
      if (posted[0].payload.steps !== 25 || posted[0].payload.cfg_scale !== 6) {
        throw new Error('Sampler settings were not sent');
      }
      if (posted[0].payload.override_settings.sd_model_checkpoint !== 'sdxl.safetensors') {
        throw new Error('The checkpoint override was not sent');
      }
      const sdBytes = await fs.readFile(sdOut);
      if (!sdBytes.equals(png)) throw new Error('A data-URI-prefixed base64 image was not decoded correctly');

      // Bare base64 (no data URI prefix) must work identically
      const bareHttp = { post: async () => ({ data: { images: [png.toString('base64')] } }) };
      const bareOut = path.join(tempDir, 'bare.png');
      await generateLocalImage(sdConfig, 'x', bareOut, bareHttp);
      if (!(await fs.readFile(bareOut)).equals(png)) throw new Error('Bare base64 was not decoded correctly');

      // An empty response must be a clear error, not a zero-byte file
      const emptyHttp = { post: async () => ({ data: { images: [] } }) };
      let sdRejected = false;
      try {
        await generateLocalImage(sdConfig, 'x', path.join(tempDir, 'empty.png'), emptyHttp);
      } catch (error) {
        sdRejected = /no image data/i.test(error.message);
      }
      if (!sdRejected) throw new Error('An empty SD WebUI response must raise a descriptive error');

      // OpenAI-compatible adapter: both b64_json and url responses
      const compatConfig = resolveLocalImageConfig({
        localMedia: { image: { backend: 'openai-compat', baseURL: 'http://127.0.0.1:8080/v1', model: 'sd' } }
      });
      const compatCalls = [];
      const b64Http = {
        post: async (url, payload) => {
          compatCalls.push({ url, payload });
          return { data: { data: [{ b64_json: png.toString('base64') }] } };
        }
      };
      const compatOut = path.join(tempDir, 'compat.png');
      await generateLocalImage(compatConfig, 'x', compatOut, b64Http);
      if (compatCalls[0].url !== 'http://127.0.0.1:8080/v1/images/generations') {
        throw new Error(`OpenAI-compatible adapter posted to the wrong path: ${compatCalls[0].url}`);
      }
      if (compatCalls[0].payload.size !== '1344x768') throw new Error('Image size was not sent');
      if (!(await fs.readFile(compatOut)).equals(png)) throw new Error('b64_json was not written');

      const urlHttp = {
        post: async () => ({ data: { data: [{ url: 'http://127.0.0.1:8080/img/1.png' }] } }),
        get: async (url, config) => {
          if (config.responseType !== 'arraybuffer') throw new Error('Image download must request arraybuffer');
          return { data: png };
        }
      };
      const urlOut = path.join(tempDir, 'url.png');
      await generateLocalImage(compatConfig, 'x', urlOut, urlHttp);
      if (!(await fs.readFile(urlOut)).equals(png)) throw new Error('A url response was not downloaded');

      // AIVideoGenerator wiring: local backend is preferred and reachable
      const generator = new AIVideoGenerator(
        { localMedia: { image: { backend: 'sdwebui', baseURL: 'http://127.0.0.1:7860', model: 'sdxl' } } },
        { http: sdHttp }
      );
      if (!generator.localImage) throw new Error('AIVideoGenerator did not pick up the local image backend');
      const wiredOut = path.join(tempDir, 'wired.png');
      await generator.generateImage('a red circle', wiredOut);
      if (!(await fs.readFile(wiredOut)).equals(png)) throw new Error('generateImage did not use the local backend');

      // A local-only setup must not fall through to simulated gradients
      const assets = await generator.generateVisualAssets('a red circle', 'modern', 1);
      if (!assets.length || !assets[0].endsWith('.png')) {
        throw new Error('generateVisualAssets must produce real images from a local-only setup');
      }

      // Local failure falls through to a cloud provider when one exists...
      const failingHttp = { post: async () => { throw new Error('backend down'); } };
      const withCloud = new AIVideoGenerator(
        {
          openai: { apiKey: 'sk-test' },
          localMedia: { image: { backend: 'sdwebui', baseURL: 'http://127.0.0.1:7860', model: 'sdxl' } }
        },
        { http: failingHttp }
      );
      let reachedOpenAI = false;
      withCloud.generateOpenAIImage = async (_prompt, imagePath) => {
        reachedOpenAI = true;
        await fs.writeFile(imagePath, png);
        return imagePath;
      };
      await withCloud.generateImage('x', path.join(tempDir, 'fallback.png'));
      if (!reachedOpenAI) throw new Error('A failing local backend must fall through to a cloud provider');

      // ...and surfaces the real error when there is nothing to fall back to
      const localOnly = new AIVideoGenerator(
        { localMedia: { image: { backend: 'sdwebui', baseURL: 'http://127.0.0.1:7860', model: 'sdxl' } } },
        { http: failingHttp }
      );
      let surfaced = '';
      try {
        await localOnly.generateImage('x', path.join(tempDir, 'nope.png'));
      } catch (error) {
        surfaced = error.message;
      }
      if (!/backend down/.test(surfaced)) {
        throw new Error(`The original local error must surface when there is no fallback, got: ${surfaced}`);
      }
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }

    this.logger.info('Local image backend test completed successfully');
  }
```

Register in `runAllTests` after `Local Text Provider`:

```js
      { name: 'Local Image Backends', test: () => this.testLocalImageBackends() },
```

Extend `testGeminiMediaProvider`'s isolation list so a developer's own local server cannot produce a false pass — replace its `envKeys` line with:

```js
    const envKeys = [
      'OPENAI_API_KEY', 'GEMINI_API_KEY', 'REPLICATE_API_KEY', 'ELEVENLABS_API_KEY',
      'LOCAL_IMAGE_BACKEND', 'LOCAL_IMAGE_BASE_URL', 'LOCAL_TTS_BASE_URL'
    ];
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node test.js 2>&1 | grep -A3 "Local Image Backends"`
Expected: FAIL with `resolveLocalImageConfig is not a function`

- [ ] **Step 3: Write minimal implementation**

In `utils/local-providers.js`, add to the requires at the top:

```js
const fs = require('fs').promises;
const path = require('path');
```

Add these constants beside `PROBE_TIMEOUT_MS`:

```js
const DEFAULT_IMAGE_WIDTH = 1344;   // SDXL-native 16:9
const DEFAULT_IMAGE_HEIGHT = 768;
const DEFAULT_IMAGE_STEPS = 30;
const DEFAULT_IMAGE_CFG_SCALE = 7;
const DEFAULT_SD_SAMPLER = 'DPM++ 2M';
const DEFAULT_JOB_TIMEOUT_MS = 300000;
```

Add the helpers and adapters before `module.exports`:

```js
function toPositiveInt(value, fallback) {
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function toPositiveNumber(value, fallback) {
  const parsed = parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseSize(value) {
  if (typeof value !== 'string' || !/^\s*\d+\s*x\s*\d+\s*$/i.test(value)) return [null, null];
  return value.trim().toLowerCase().split('x').map(part => parseInt(part.trim(), 10));
}

function resolveLocalImageConfig(credentials = {}) {
  const configured = (credentials.localMedia && credentials.localMedia.image) || {};
  const backend = configured.backend || process.env.LOCAL_IMAGE_BACKEND || null;
  const baseURL = normalizeBaseURL(configured.baseURL || process.env.LOCAL_IMAGE_BASE_URL);

  if (!backend || !baseURL || !LOCAL_IMAGE_BACKENDS[backend]) return null;

  const [envWidth, envHeight] = parseSize(process.env.LOCAL_IMAGE_SIZE);

  return {
    backend,
    baseURL,
    model: configured.model || process.env.LOCAL_IMAGE_MODEL || null,
    width: toPositiveInt(configured.width ?? envWidth, DEFAULT_IMAGE_WIDTH),
    height: toPositiveInt(configured.height ?? envHeight, DEFAULT_IMAGE_HEIGHT),
    steps: toPositiveInt(configured.steps ?? process.env.LOCAL_IMAGE_STEPS, DEFAULT_IMAGE_STEPS),
    cfgScale: toPositiveNumber(configured.cfgScale ?? process.env.LOCAL_IMAGE_CFG_SCALE, DEFAULT_IMAGE_CFG_SCALE),
    negativePrompt: configured.negativePrompt ?? process.env.LOCAL_IMAGE_NEGATIVE_PROMPT ?? '',
    sampler: configured.sampler || DEFAULT_SD_SAMPLER,
    workflowPath: configured.workflowPath || process.env.COMFYUI_WORKFLOW_PATH || null,
    timeoutMs: toPositiveInt(process.env.LOCAL_IMAGE_TIMEOUT_MS, DEFAULT_JOB_TIMEOUT_MS)
  };
}

async function writeBase64Image(encoded, outputPath) {
  // Some SD WebUI forks return a full data URI rather than bare base64
  const bare = String(encoded).replace(/^data:image\/[a-z+]+;base64,/i, '');
  const buffer = Buffer.from(bare, 'base64');
  if (!buffer.length) throw new Error('The local image backend returned no image data');
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, buffer);
}

async function downloadToFile(url, outputPath, http) {
  const response = await http.get(url, { responseType: 'arraybuffer', timeout: 60000 });
  const buffer = Buffer.from(response.data);
  if (!buffer.length) throw new Error('The local image backend returned an empty download');
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, buffer);
}

async function generateSDWebUIImage(config, prompt, outputPath, http) {
  const payload = {
    prompt,
    negative_prompt: config.negativePrompt || '',
    width: config.width,
    height: config.height,
    steps: config.steps,
    cfg_scale: config.cfgScale,
    sampler_name: config.sampler,
    batch_size: 1,
    n_iter: 1
  };
  if (config.model) {
    payload.override_settings = { sd_model_checkpoint: config.model };
  }

  const response = await http.post(`${config.baseURL}/sdapi/v1/txt2img`, payload, { timeout: config.timeoutMs });
  const encoded = response.data && response.data.images && response.data.images[0];
  if (!encoded) throw new Error('Stable Diffusion WebUI returned no image data');

  await writeBase64Image(encoded, outputPath);
  return outputPath;
}

async function generateOpenAICompatImage(config, prompt, outputPath, http) {
  const payload = {
    prompt,
    n: 1,
    size: `${config.width}x${config.height}`,
    response_format: 'b64_json'
  };
  if (config.model) payload.model = config.model;

  const response = await http.post(`${config.baseURL}/images/generations`, payload, { timeout: config.timeoutMs });
  const item = response.data && response.data.data && response.data.data[0];
  if (!item) throw new Error('The local images endpoint returned no image data');

  if (item.b64_json) {
    await writeBase64Image(item.b64_json, outputPath);
    return outputPath;
  }
  if (item.url) {
    await downloadToFile(item.url, outputPath, http);
    return outputPath;
  }
  throw new Error('The local images endpoint returned neither b64_json nor a url');
}

async function generateLocalImage(config, prompt, outputPath, http = axios) {
  if (!config || !config.baseURL) throw new Error('No local image backend is configured');

  switch (config.backend) {
    case 'sdwebui':
      return generateSDWebUIImage(config, prompt, outputPath, http);
    case 'openai-compat':
      return generateOpenAICompatImage(config, prompt, outputPath, http);
    default:
      throw new Error(`Unknown local image backend "${config.backend}"`);
  }
}
```

Add to `module.exports`: `resolveLocalImageConfig`, `generateLocalImage`, `writeBase64Image`.

In `utils/ai-video-generator.js`, add to the requires:

```js
const { resolveLocalImageConfig, generateLocalImage } = require('./local-providers');
```

Change the constructor signature to `constructor(credentials, options = {})` and add, just before the ElevenLabs configuration block:

```js
    // Injectable so the local adapters are testable without a running server
    this.http = options.http || axios;

    // Locally hosted image backend (SD WebUI, ComfyUI, or an OpenAI-compatible
    // images endpoint). Explicitly configured, so it takes priority over cloud.
    this.localImage = resolveLocalImageConfig(credentials);
    if (this.localImage) {
      this.logger.info(`Local image backend initialized (${this.localImage.backend} at ${this.localImage.baseURL})`);
    }
```

In `generateVisualAssets`, widen the bail-out:

```js
      if (!this.openai && !this.gemini && !this.localImage) {
        return await this.simulateVisualAssets(prompt, style, count);
      }
```

In `generateImage`, insert ahead of the OpenAI branch:

```js
    if (this.localImage) {
      try {
        return await generateLocalImage(this.localImage, prompt, imagePath, this.http);
      } catch (error) {
        // Preserve the real cause when local is the only option
        if (!this.openai && !this.gemini) throw error;
        this.logger.warn(`Local image generation failed (${error.message}); falling back to a cloud provider`);
      }
    }
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node test.js 2>&1 | grep -E "Local Image Backends|Gemini Media Provider|Slideshow Renderer|Tests passed|Tests failed"`
Expected: `Local Image Backends - PASSED`, existing media tests still PASSED.

Run: `npm run lint`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add utils/local-providers.js utils/ai-video-generator.js test.js
git commit -m "feat: generate images with SD WebUI and local OpenAI-compatible backends"
```

---

### Task 5: ComfyUI backend

**Files:**
- Create: `config/comfyui-workflow.default.json`
- Modify: `utils/local-providers.js` (`patchComfyWorkflow`, `workflowUsesTokens`, `generateComfyUIImage`, dispatcher case)
- Modify: `test.js` (one new test)

**Interfaces:**
- Consumes: `resolveLocalImageConfig`, `generateLocalImage` dispatcher, `writeBase64Image` from Task 4.
- Produces:
  - `COMFY_TOKENS: string[]` — `['__PROMPT__','__NEGATIVE__','__WIDTH__','__HEIGHT__','__SEED__','__CKPT__']`
  - `patchComfyWorkflow(workflow, values) -> object` — deep substitution preserving native types
  - `workflowUsesTokens(workflow) -> boolean` (consumed by the Task 7 wizard, which warns when a user-supplied workflow carries no tokens)

- [ ] **Step 1: Write the failing test**

Add to `test.js` after `testLocalImageBackends`:

```js
  async testComfyUIBackend() {
    const fs = require('fs').promises;
    const os = require('os');
    const {
      COMFY_TOKENS,
      patchComfyWorkflow,
      workflowUsesTokens,
      resolveLocalImageConfig,
      generateLocalImage
    } = require('./utils/local-providers');

    // The bundled template must exist and be a usable API-format graph
    const templatePath = path.join(__dirname, 'config', 'comfyui-workflow.default.json');
    const template = JSON.parse(await fs.readFile(templatePath, 'utf8'));
    if (!workflowUsesTokens(template)) {
      throw new Error('The bundled ComfyUI workflow carries none of the substitution tokens');
    }
    const classTypes = Object.values(template).map(node => node.class_type);
    for (const required of ['CheckpointLoaderSimple', 'CLIPTextEncode', 'KSampler', 'VAEDecode', 'SaveImage']) {
      if (!classTypes.includes(required)) {
        throw new Error(`The bundled workflow is missing a ${required} node`);
      }
    }
    if (COMFY_TOKENS.length !== 6) throw new Error('Expected six substitution tokens');

    // Substitution must preserve native types: width/height/seed stay numbers
    const patched = patchComfyWorkflow(template, {
      __PROMPT__: 'a red circle',
      __NEGATIVE__: 'blurry',
      __WIDTH__: 1344,
      __HEIGHT__: 768,
      __SEED__: 12345,
      __CKPT__: 'sdxl.safetensors'
    });
    const serialized = JSON.stringify(patched);
    if (serialized.includes('__PROMPT__') || serialized.includes('__WIDTH__')) {
      throw new Error('Tokens survived substitution');
    }
    if (!serialized.includes('a red circle')) throw new Error('The prompt was not substituted');
    const latent = Object.values(patched).find(node => node.class_type === 'EmptyLatentImage');
    if (latent.inputs.width !== 1344 || typeof latent.inputs.width !== 'number') {
      throw new Error('Numeric tokens must substitute as numbers, not strings');
    }
    const sampler = Object.values(patched).find(node => node.class_type === 'KSampler');
    if (sampler.inputs.seed !== 12345 || typeof sampler.inputs.seed !== 'number') {
      throw new Error('The seed must substitute as a number');
    }
    // Node wiring is [nodeId, slot] pairs and must survive untouched
    if (!Array.isArray(sampler.inputs.model) || sampler.inputs.model.length !== 2) {
      throw new Error('Substitution corrupted the node wiring');
    }

    // A workflow with no tokens is left alone rather than mangled
    const tokenless = { 1: { class_type: 'SaveImage', inputs: { filename_prefix: 'mine' } } };
    if (workflowUsesTokens(tokenless)) throw new Error('workflowUsesTokens must be false for a tokenless graph');
    if (JSON.stringify(patchComfyWorkflow(tokenless, { __PROMPT__: 'x' })) !== JSON.stringify(tokenless)) {
      throw new Error('A tokenless workflow must pass through unchanged');
    }

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lumen-comfy-'));
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
      'base64'
    );

    try {
      const config = resolveLocalImageConfig({
        localMedia: {
          image: { backend: 'comfyui', baseURL: 'http://127.0.0.1:8188', model: 'sdxl.safetensors' }
        }
      });

      // submit -> poll -> fetch, in that order, with the queued state handled
      const requests = [];
      let historyCalls = 0;
      const http = {
        post: async (url, body) => {
          requests.push(url);
          if (!body.prompt || !body.client_id) throw new Error('Submission must carry prompt and client_id');
          return { data: { prompt_id: 'abc-123' } };
        },
        get: async (url, config2) => {
          requests.push(url);
          if (url.includes('/history/')) {
            historyCalls++;
            // First poll: still queued, no outputs yet
            if (historyCalls === 1) return { data: {} };
            return {
              data: {
                'abc-123': {
                  outputs: { 9: { images: [{ filename: 'out_001.png', subfolder: '', type: 'output' }] } }
                }
              }
            };
          }
          if (config2.responseType !== 'arraybuffer') throw new Error('The image fetch must use arraybuffer');
          return { data: png };
        }
      };

      const outputPath = path.join(tempDir, 'comfy.png');
      await generateLocalImage(config, 'a red circle', outputPath, http);

      if (requests[0] !== 'http://127.0.0.1:8188/prompt') {
        throw new Error(`Expected a submission to /prompt, got ${requests[0]}`);
      }
      if (!requests[1].includes('/history/abc-123')) {
        throw new Error(`Expected polling of /history/abc-123, got ${requests[1]}`);
      }
      if (historyCalls < 2) throw new Error('A queued job must be polled until outputs appear');
      const fetchUrl = requests[requests.length - 1];
      if (!fetchUrl.includes('/view?') || !fetchUrl.includes('filename=out_001.png')) {
        throw new Error(`Expected the output to be fetched from /view, got ${fetchUrl}`);
      }
      if (!(await fs.readFile(outputPath)).equals(png)) throw new Error('The ComfyUI output was not written');

      // ComfyUI cannot run without a checkpoint — say so before submitting
      const noModel = resolveLocalImageConfig({
        localMedia: { image: { backend: 'comfyui', baseURL: 'http://127.0.0.1:8188' } }
      });
      let explained = false;
      try {
        await generateLocalImage(noModel, 'x', path.join(tempDir, 'x.png'), http);
      } catch (error) {
        explained = /checkpoint/i.test(error.message);
      }
      if (!explained) throw new Error('A missing ComfyUI checkpoint must produce a descriptive error');

      // A job that never finishes must time out rather than hang forever
      const stuck = { ...config, timeoutMs: 10 };
      const stuckHttp = {
        post: async () => ({ data: { prompt_id: 'stuck' } }),
        get: async () => ({ data: {} })
      };
      let timedOut = false;
      try {
        await generateLocalImage(stuck, 'x', path.join(tempDir, 'stuck.png'), stuckHttp);
      } catch (error) {
        timedOut = /did not finish/i.test(error.message);
      }
      if (!timedOut) throw new Error('A stalled ComfyUI job must time out with a clear error');

      // A finished job with no image output must not write a zero-byte file
      const emptyHttp = {
        post: async () => ({ data: { prompt_id: 'empty' } }),
        get: async () => ({ data: { empty: { outputs: { 9: {} } } } })
      };
      let noImage = false;
      try {
        await generateLocalImage(config, 'x', path.join(tempDir, 'none.png'), emptyHttp);
      } catch (error) {
        noImage = /no image output/i.test(error.message);
      }
      if (!noImage) throw new Error('A job producing no images must raise a descriptive error');
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }

    this.logger.info('ComfyUI backend test completed successfully');
  }
```

Register in `runAllTests` after `Local Image Backends`:

```js
      { name: 'ComfyUI Backend', test: () => this.testComfyUIBackend() },
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node test.js 2>&1 | grep -A3 "ComfyUI Backend"`
Expected: FAIL with `ENOENT ... config/comfyui-workflow.default.json`

- [ ] **Step 3a: Create the workflow template**

Create `config/comfyui-workflow.default.json`. This is ComfyUI's API format (the "Save (API Format)" export), with substitution tokens in place of the values the agent drives:

```json
{
  "3": {
    "class_type": "KSampler",
    "inputs": {
      "seed": "__SEED__",
      "steps": 30,
      "cfg": 7,
      "sampler_name": "dpmpp_2m",
      "scheduler": "karras",
      "denoise": 1,
      "model": ["4", 0],
      "positive": ["6", 0],
      "negative": ["7", 0],
      "latent_image": ["5", 0]
    }
  },
  "4": {
    "class_type": "CheckpointLoaderSimple",
    "inputs": { "ckpt_name": "__CKPT__" }
  },
  "5": {
    "class_type": "EmptyLatentImage",
    "inputs": { "width": "__WIDTH__", "height": "__HEIGHT__", "batch_size": 1 }
  },
  "6": {
    "class_type": "CLIPTextEncode",
    "inputs": { "text": "__PROMPT__", "clip": ["4", 1] }
  },
  "7": {
    "class_type": "CLIPTextEncode",
    "inputs": { "text": "__NEGATIVE__", "clip": ["4", 1] }
  },
  "8": {
    "class_type": "VAEDecode",
    "inputs": { "samples": ["3", 0], "vae": ["4", 2] }
  },
  "9": {
    "class_type": "SaveImage",
    "inputs": { "filename_prefix": "lumen", "images": ["8", 0] }
  }
}
```

- [ ] **Step 3b: Implement the adapter**

In `utils/local-providers.js`, add beside the other constants:

```js
const COMFY_TOKENS = ['__PROMPT__', '__NEGATIVE__', '__WIDTH__', '__HEIGHT__', '__SEED__', '__CKPT__'];
const COMFY_POLL_INTERVAL_MS = 1500;
const COMFY_TOKEN_PATTERN = /__(?:PROMPT|NEGATIVE|WIDTH|HEIGHT|SEED|CKPT)__/g;
```

Add before `generateLocalImage`:

```js
function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Substitute by token rather than by node id or class_type: a user can point
// workflowPath at their own exported graph and only needs to paste the tokens
// into the fields they want driven. Nothing breaks when they swap a sampler.
function patchComfyWorkflow(workflow, values) {
  const substitute = (node) => {
    if (Array.isArray(node)) return node.map(substitute);

    if (node && typeof node === 'object') {
      const out = {};
      for (const [key, value] of Object.entries(node)) out[key] = substitute(value);
      return out;
    }

    if (typeof node === 'string') {
      // A value that is exactly one token keeps the substituted native type,
      // so width/height/seed stay numbers as ComfyUI requires
      if (Object.prototype.hasOwnProperty.call(values, node)) return values[node];
      return node.replace(COMFY_TOKEN_PATTERN, match =>
        Object.prototype.hasOwnProperty.call(values, match) ? String(values[match]) : match
      );
    }

    return node;
  };

  return substitute(workflow);
}

function workflowUsesTokens(workflow) {
  const serialized = JSON.stringify(workflow);
  return COMFY_TOKENS.some(token => serialized.includes(token));
}

function comfyViewURL(baseURL, image) {
  // URLSearchParams is not in the project's eslint globals
  const query = [
    `filename=${encodeURIComponent(image.filename)}`,
    `subfolder=${encodeURIComponent(image.subfolder || '')}`,
    `type=${encodeURIComponent(image.type || 'output')}`
  ].join('&');
  return `${baseURL}/view?${query}`;
}

async function generateComfyUIImage(config, prompt, outputPath, http) {
  if (!config.model) {
    throw new Error(
      'ComfyUI needs a checkpoint name. Pick one with: npm run walkthrough (or set LOCAL_IMAGE_MODEL).'
    );
  }

  const workflowPath = config.workflowPath
    || path.join(__dirname, '..', 'config', 'comfyui-workflow.default.json');
  const template = JSON.parse(await fs.readFile(workflowPath, 'utf8'));

  const patched = patchComfyWorkflow(template, {
    __PROMPT__: prompt,
    __NEGATIVE__: config.negativePrompt || '',
    __WIDTH__: config.width,
    __HEIGHT__: config.height,
    __SEED__: Math.floor(Math.random() * 2147483647),
    __CKPT__: config.model
  });

  const clientId = `lumen-${Math.random().toString(36).slice(2, 10)}`;
  const submission = await http.post(
    `${config.baseURL}/prompt`,
    { prompt: patched, client_id: clientId },
    { timeout: 30000 }
  );

  const promptId = submission.data && submission.data.prompt_id;
  if (!promptId) throw new Error('ComfyUI did not return a prompt_id');

  const deadline = Date.now() + config.timeoutMs;
  let outputs = null;
  while (Date.now() < deadline) {
    const history = await http.get(`${config.baseURL}/history/${promptId}`, { timeout: 15000 });
    const entry = history.data && history.data[promptId];
    if (entry && entry.outputs) {
      outputs = entry.outputs;
      break;
    }
    await delay(COMFY_POLL_INTERVAL_MS);
  }

  if (!outputs) {
    throw new Error(`ComfyUI did not finish within ${Math.round(config.timeoutMs / 1000)}s`);
  }

  const image = Object.values(outputs)
    .flatMap(node => (node && node.images) || [])
    .find(candidate => candidate && candidate.filename);
  if (!image) throw new Error('ComfyUI finished but produced no image output');

  await downloadToFile(comfyViewURL(config.baseURL, image), outputPath, http);
  return outputPath;
}
```

Add the dispatcher case in `generateLocalImage`, before `default`:

```js
    case 'comfyui':
      return generateComfyUIImage(config, prompt, outputPath, http);
```

Add to `module.exports`: `COMFY_TOKENS`, `patchComfyWorkflow`, `workflowUsesTokens`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node test.js 2>&1 | grep -E "ComfyUI Backend|Local Image Backends|Tests passed|Tests failed"`
Expected: both PASSED.

Run: `npm run lint`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add config/comfyui-workflow.default.json utils/local-providers.js test.js
git commit -m "feat: generate images through ComfyUI workflows"
```

---

### Task 6: Local narration

**Files:**
- Modify: `utils/local-providers.js` (`resolveLocalTTSConfig`, `generateLocalTTS`)
- Modify: `utils/ai-video-generator.js` (constructor, `generateTTSAudio`)
- Modify: `test.js` (one new test)

**Interfaces:**
- Consumes: `normalizeBaseURL` from Task 1.
- Produces:
  - `resolveLocalTTSConfig(credentials) -> {baseURL, model, voice} | null`
  - `generateLocalTTS(config, text, outputPath, http) -> Promise<string>`
  - `AIVideoGenerator` field `localTTS`

- [ ] **Step 1: Write the failing test**

Add to `test.js` after `testComfyUIBackend`:

```js
  async testLocalNarration() {
    const fs = require('fs').promises;
    const os = require('os');
    const { resolveLocalTTSConfig, generateLocalTTS } = require('./utils/local-providers');
    const { AIVideoGenerator } = require('./utils/ai-video-generator');

    const envKeys = [
      'LOCAL_TTS_BASE_URL', 'LOCAL_TTS_MODEL', 'LOCAL_TTS_VOICE',
      'OPENAI_API_KEY', 'GEMINI_API_KEY', 'ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID'
    ];
    const savedEnv = {};
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lumen-local-tts-'));
    const audio = Buffer.from('ID3fake-mp3-bytes');

    try {
      if (resolveLocalTTSConfig({}) !== null) {
        throw new Error('resolveLocalTTSConfig must return null when nothing is configured');
      }

      const config = resolveLocalTTSConfig({
        localMedia: { tts: { baseURL: 'http://127.0.0.1:8000/v1/' } }
      });
      if (config.baseURL !== 'http://127.0.0.1:8000/v1') throw new Error('The TTS base URL was not normalized');
      if (!config.model || !config.voice) throw new Error('Model and voice must have defaults');

      process.env.LOCAL_TTS_BASE_URL = 'http://127.0.0.1:9000/v1';
      process.env.LOCAL_TTS_VOICE = 'nova';
      const fromEnv = resolveLocalTTSConfig({});
      if (fromEnv.voice !== 'nova') throw new Error('LOCAL_TTS_VOICE was not applied');
      for (const key of ['LOCAL_TTS_BASE_URL', 'LOCAL_TTS_VOICE']) delete process.env[key];

      // The adapter posts an OpenAI-shaped speech request and writes the bytes
      const posted = [];
      const http = {
        post: async (url, payload, options) => {
          posted.push({ url, payload, options });
          return { data: audio };
        }
      };
      const outputPath = path.join(tempDir, 'narration.mp3');
      await generateLocalTTS(config, 'Hello there.', outputPath, http);
      if (posted[0].url !== 'http://127.0.0.1:8000/v1/audio/speech') {
        throw new Error(`Local TTS posted to the wrong path: ${posted[0].url}`);
      }
      if (posted[0].payload.input !== 'Hello there.') throw new Error('The narration text was not sent as input');
      if (posted[0].payload.response_format !== 'mp3') throw new Error('mp3 must be requested');
      if (posted[0].options.responseType !== 'arraybuffer') throw new Error('Audio must be fetched as arraybuffer');
      if (!(await fs.readFile(outputPath)).equals(audio)) throw new Error('The audio bytes were not written');

      // Empty audio is an error, not a zero-byte file the pipeline treats as valid
      const emptyHttp = { post: async () => ({ data: Buffer.alloc(0) }) };
      let rejected = false;
      try {
        await generateLocalTTS(config, 'x', path.join(tempDir, 'empty.mp3'), emptyHttp);
      } catch (error) {
        rejected = /empty audio/i.test(error.message);
      }
      if (!rejected) throw new Error('Empty audio must raise a descriptive error');

      // Local narration is preferred over a configured cloud provider
      const generator = new AIVideoGenerator(
        {
          elevenLabs: { apiKey: 'el-test', voiceId: 'v1' },
          localMedia: { tts: { baseURL: 'http://127.0.0.1:8000/v1' } }
        },
        { http }
      );
      if (!generator.localTTS) throw new Error('AIVideoGenerator did not pick up the local narration server');
      let reachedElevenLabs = false;
      generator.generateElevenLabsTTS = async () => { reachedElevenLabs = true; };
      const wired = path.join(tempDir, 'wired.mp3');
      await generator.generateTTSAudio('Hello there.', wired);
      if (reachedElevenLabs) throw new Error('A configured local narration server must take priority');
      if (!(await fs.readFile(wired)).equals(audio)) throw new Error('generateTTSAudio did not use the local server');

      // ...but a failure falls through to the rest of the chain
      const failing = { post: async () => { throw new Error('tts down'); } };
      const withFallback = new AIVideoGenerator(
        {
          elevenLabs: { apiKey: 'el-test', voiceId: 'v1' },
          localMedia: { tts: { baseURL: 'http://127.0.0.1:8000/v1' } }
        },
        { http: failing }
      );
      let fellBack = false;
      withFallback.generateElevenLabsTTS = async (_text, out) => {
        fellBack = true;
        await fs.writeFile(out, audio);
        return out;
      };
      await withFallback.generateTTSAudio('x', path.join(tempDir, 'fallback.mp3'));
      if (!fellBack) throw new Error('A failing local narration server must fall through to the next provider');
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }

    this.logger.info('Local narration test completed successfully');
  }
```

Register in `runAllTests` after `ComfyUI Backend`:

```js
      { name: 'Local Narration', test: () => this.testLocalNarration() },
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node test.js 2>&1 | grep -A3 "Local Narration"`
Expected: FAIL with `resolveLocalTTSConfig is not a function`

- [ ] **Step 3: Write minimal implementation**

In `utils/local-providers.js`, add constants and functions before `module.exports`:

```js
const DEFAULT_LOCAL_TTS_MODEL = 'tts-1';
const DEFAULT_LOCAL_TTS_VOICE = 'alloy';
const LOCAL_TTS_TIMEOUT_MS = 120000;

function resolveLocalTTSConfig(credentials = {}) {
  const configured = (credentials.localMedia && credentials.localMedia.tts) || {};
  const baseURL = normalizeBaseURL(configured.baseURL || process.env.LOCAL_TTS_BASE_URL);
  if (!baseURL) return null;

  return {
    baseURL,
    model: configured.model || process.env.LOCAL_TTS_MODEL || DEFAULT_LOCAL_TTS_MODEL,
    voice: configured.voice || process.env.LOCAL_TTS_VOICE || DEFAULT_LOCAL_TTS_VOICE
  };
}

async function generateLocalTTS(config, text, outputPath, http = axios) {
  if (!config || !config.baseURL) throw new Error('No local narration server is configured');

  const response = await http.post(
    `${config.baseURL}/audio/speech`,
    { model: config.model, input: text, voice: config.voice, response_format: 'mp3' },
    { responseType: 'arraybuffer', timeout: LOCAL_TTS_TIMEOUT_MS }
  );

  // These servers return a real container, so unlike the Gemini PCM path there
  // is nothing to transcode.
  const buffer = Buffer.from(response.data);
  if (!buffer.length) throw new Error('The local narration server returned empty audio');

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, buffer);
  return outputPath;
}
```

Add to `module.exports`: `resolveLocalTTSConfig`, `generateLocalTTS`.

In `utils/ai-video-generator.js`, extend the require:

```js
const {
  resolveLocalImageConfig,
  generateLocalImage,
  resolveLocalTTSConfig,
  generateLocalTTS
} = require('./local-providers');
```

Add to the constructor, right after the `this.localImage` block:

```js
    this.localTTS = resolveLocalTTSConfig(credentials);
    if (this.localTTS) {
      this.logger.info(`Local narration server initialized (${this.localTTS.baseURL})`);
    }
```

In `generateTTSAudio`, insert as the first branch inside the `try`:

```js
      // An explicitly configured local server is free and deliberate, so it wins
      if (this.localTTS) {
        try {
          return await generateLocalTTS(this.localTTS, text, outputPath, this.http);
        } catch (error) {
          this.logger.warn(`Local narration failed (${error.message}); trying the remaining providers`);
        }
      }
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node test.js 2>&1 | grep -E "Local Narration|Gemini Media Provider|Tests passed|Tests failed"`
Expected: PASSED, suite green.

Run: `npm run lint`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add utils/local-providers.js utils/ai-video-generator.js test.js
git commit -m "feat: narrate with a local OpenAI-compatible speech server"
```

---

### Task 7: Guided walkthrough support

**Files:**
- Modify: `walkthrough.js` (`AI_PROVIDER_GUIDE`, `stepAIProvider`, `validateAIKey`, new `promptLocalTextProvider` and `stepLocalMedia`)
- Modify: `test.js` (`testWalkthroughModule`)

**Interfaces:**
- Consumes: everything from Tasks 1-6.
- Produces: `AI_PROVIDER_GUIDE.ollama` / `.lmstudio` / `.custom`, each with `kind: 'local'`, `setupUrl`, `defaultBaseURL`, `models: []`, `defaultModel: null`, and `save(credentials, apiKey, model, baseURL)` / `validationCreds(apiKey, model, baseURL)`.

- [ ] **Step 1: Write the failing test**

In `test.js`, replace the field-presence loop inside `testWalkthroughModule` (the `for (const [id, guide] of Object.entries(AI_PROVIDER_GUIDE))` block) with:

```js
    // Every guided provider must be complete and coherent. Local runtimes are
    // configured by URL and discover their models by probing, so they carry
    // setupUrl/defaultBaseURL where cloud entries carry keyUrl/models.
    for (const [id, guide] of Object.entries(AI_PROVIDER_GUIDE)) {
      const isLocal = guide.kind === 'local';
      const requiredFields = isLocal
        ? ['label', 'setupUrl', 'instructions', 'save', 'validationCreds']
        : ['label', 'keyUrl', 'instructions', 'models', 'defaultModel', 'save', 'validationCreds'];

      for (const field of requiredFields) {
        if (!guide[field]) {
          throw new Error(`Provider guide "${id}" is missing "${field}"`);
        }
      }

      if (isLocal) {
        if (JSON.stringify(guide.models) !== '[]') {
          throw new Error(`Local provider guide "${id}" must discover models by probing, not list them`);
        }
        if (guide.defaultModel !== null) {
          throw new Error(`Local provider guide "${id}" must not presume a default model`);
        }
      } else if (!guide.models.includes(guide.defaultModel)) {
        throw new Error(`Provider guide "${id}" default model is not in its model list`);
      }

      // save() must produce credentials that pass validation
      const credentials = {};
      if (isLocal) {
        guide.save(credentials, '', 'test-model', guide.defaultBaseURL || 'http://localhost:9999/v1');
      } else {
        guide.save(credentials, 'test-key', guide.defaultModel);
      }
      const manager = new CredentialManager();
      manager.credentials = { youtube: { client_id: 'x' }, ...credentials };

      const envKeys = [
        ...Object.values(PROVIDERS).map(p => p.envKey),
        'LOCAL_AI_MODEL', 'LOCAL_AI_API_KEY', 'GEMINI_API_KEY'
      ];
      const savedEnv = {};
      for (const key of envKeys) {
        savedEnv[key] = process.env[key];
        delete process.env[key];
      }
      try {
        if (manager.getMissingCredentials().length !== 0) {
          throw new Error(`Provider guide "${id}" save() output fails credential validation`);
        }
      } finally {
        for (const key of envKeys) {
          if (savedEnv[key] === undefined) {
            delete process.env[key];
          } else {
            process.env[key] = savedEnv[key];
          }
        }
      }
    }

    // Every runtime preset must be reachable from the wizard
    for (const id of ['ollama', 'lmstudio', 'custom']) {
      if (AI_PROVIDER_GUIDE[id]?.kind !== 'local') {
        throw new Error(`The walkthrough must offer local runtime "${id}"`);
      }
    }
    if (typeof walkthrough.promptLocalTextProvider !== 'function') {
      throw new Error('SetupWalkthrough.promptLocalTextProvider is not implemented');
    }
    if (typeof walkthrough.stepLocalMedia !== 'function') {
      throw new Error('SetupWalkthrough.stepLocalMedia is not implemented');
    }
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node test.js 2>&1 | grep -A3 "Walkthrough Module"`
Expected: FAIL with `The walkthrough must offer local runtime "ollama"`

- [ ] **Step 3a: Add the guide entries**

In `walkthrough.js`, extend the require:

```js
const {
  LOCAL_TEXT_RUNTIMES,
  LOCAL_IMAGE_BACKENDS,
  isValidBaseURL,
  normalizeBaseURL,
  probeLocalText,
  probeLocalImage,
  probeLocalTTS,
  workflowUsesTokens
} = require('./utils/local-providers');
```

`walkthrough.js` already requires `fs` as `require('fs').promises`, which the
workflow-token check below uses.

Append to `AI_PROVIDER_GUIDE`, after `glm`. Note `save`/`validationCreds` take a fourth `baseURL` argument; the cloud entries ignore it, so the signature stays uniform:

```js
  ollama: {
    kind: 'local',
    label: 'Ollama (local) — free and private, runs on your own machine',
    setupUrl: LOCAL_TEXT_RUNTIMES.ollama.setupUrl,
    defaultBaseURL: LOCAL_TEXT_RUNTIMES.ollama.defaultBaseURL,
    instructions: [
      'Install Ollama from ollama.com',
      'Pull a model, e.g. ollama pull llama3.3',
      'Leave it running — there is no API key and no bill'
    ],
    models: [],
    defaultModel: null,
    covers: 'scripts only (add a local image backend, or a cloud key, for images/voice)',
    save(credentials, apiKey, model, baseURL) {
      credentials.aiProvider = { provider: 'ollama', baseURL, apiKey: apiKey || '', model };
    },
    validationCreds: (apiKey, model, baseURL) => ({
      aiProvider: { provider: 'ollama', apiKey, model, baseURL }
    })
  },
  lmstudio: {
    kind: 'local',
    label: 'LM Studio (local) — desktop app with a model browser',
    setupUrl: LOCAL_TEXT_RUNTIMES.lmstudio.setupUrl,
    defaultBaseURL: LOCAL_TEXT_RUNTIMES.lmstudio.defaultBaseURL,
    instructions: [
      'Install LM Studio from lmstudio.ai',
      'Download a model from its built-in browser',
      'Open the Developer/Server tab and click Start Server'
    ],
    models: [],
    defaultModel: null,
    covers: 'scripts only (add a local image backend, or a cloud key, for images/voice)',
    save(credentials, apiKey, model, baseURL) {
      credentials.aiProvider = { provider: 'lmstudio', baseURL, apiKey: apiKey || '', model };
    },
    validationCreds: (apiKey, model, baseURL) => ({
      aiProvider: { provider: 'lmstudio', apiKey, model, baseURL }
    })
  },
  custom: {
    kind: 'local',
    label: 'Other local server (llama.cpp, vLLM, LocalAI, TGI)',
    setupUrl: LOCAL_TEXT_RUNTIMES.custom.setupUrl,
    defaultBaseURL: LOCAL_TEXT_RUNTIMES.custom.defaultBaseURL,
    instructions: [
      'Start your server with its OpenAI-compatible API enabled',
      'Note the base URL it prints — it usually ends in /v1',
      'Have a bearer token ready only if your server requires one'
    ],
    models: [],
    defaultModel: null,
    covers: 'scripts only (add a local image backend, or a cloud key, for images/voice)',
    save(credentials, apiKey, model, baseURL) {
      credentials.aiProvider = { provider: 'custom', baseURL, apiKey: apiKey || '', model };
    },
    validationCreds: (apiKey, model, baseURL) => ({
      aiProvider: { provider: 'custom', apiKey, model, baseURL }
    })
  }
```

- [ ] **Step 3b: Branch the wizard**

In `stepAIProvider`, replace the line that reads `const guide = AI_PROVIDER_GUIDE[providerId];` and the cloud key instructions that follow it with:

```js
    const guide = AI_PROVIDER_GUIDE[providerId];

    if (guide.kind === 'local') {
      await this.promptLocalTextProvider(guide);
      await this.stepLocalMedia();
      return;
    }

    console.log(chalk.cyan(`\nHow to get your key (${guide.keyHint}):`));
```

At the very end of `stepAIProvider` — both the success `return` after saving and the skip paths — the cloud flow should also offer local media. The simplest correct shape is to rename the existing body to `promptCloudTextProvider(guide)` and have `stepAIProvider` end with:

```js
    await this.promptCloudTextProvider(guide);
    await this.stepLocalMedia();
```

Add the two new methods after `validateAIKey`:

```js
  async promptLocalTextProvider(guide) {
    console.log(chalk.cyan('\nHow to set this up:'));
    guide.instructions.forEach((line, i) => console.log(chalk.white(`  ${i + 1}. ${line}`)));
    console.log(chalk.white(`  → ${chalk.blue(guide.setupUrl)}`));
    console.log(chalk.gray(`  This covers: ${guide.covers}`));
    console.log(chalk.gray('  Nothing leaves your machine, and there is no per-request cost.'));

    while (true) {
      const { baseURL } = await inquirer.prompt([{
        type: 'input',
        name: 'baseURL',
        message: 'Base URL of your local server (leave empty to skip this step):',
        default: guide.defaultBaseURL || undefined
      }]);

      if (!baseURL || !baseURL.trim()) {
        console.log(chalk.yellow('  Skipped — configure later with: npm run walkthrough'));
        return;
      }

      if (!isValidBaseURL(baseURL)) {
        console.log(chalk.red('  ✗ That is not a valid http:// or https:// URL.'));
        continue;
      }

      const { apiKey } = await inquirer.prompt([{
        type: 'password',
        name: 'apiKey',
        mask: '*',
        message: 'Bearer token (press Enter if your server does not need one):'
      }]);

      console.log(chalk.gray('  Asking the server which models it has...'));
      const probe = await probeLocalText(baseURL, apiKey.trim());

      if (!probe.ok) {
        console.log(chalk.red(`  ✗ ${probe.error}`));
        const { retry } = await inquirer.prompt([{
          type: 'confirm', name: 'retry', message: 'Try a different address?', default: true
        }]);
        if (!retry) {
          console.log(chalk.yellow('  Skipped — configure later with: npm run walkthrough'));
          return;
        }
        continue;
      }

      let model;
      if (probe.models.length) {
        console.log(chalk.green(`  ✓ Found ${probe.models.length} model(s)`));
        ({ model } = await inquirer.prompt([{
          type: 'list', name: 'model', message: 'Model to use:', choices: probe.models
        }]));
      } else {
        console.log(chalk.yellow('  The server answered but lists no models.'));
        ({ model } = await inquirer.prompt([{
          type: 'input', name: 'model', message: 'Model name to request:'
        }]));
      }

      console.log(chalk.gray('  Testing it with a tiny request...'));
      const ok = await this.validateAIKey(guide, apiKey.trim(), model, normalizeBaseURL(baseURL));

      if (ok) {
        guide.save(this.cm.credentials, apiKey.trim(), model, normalizeBaseURL(baseURL));
        await this.cm.saveCredentials();
        console.log(chalk.green('  ✓ Your local model works! Saved.'));
        return;
      }

      const { retry } = await inquirer.prompt([{
        type: 'confirm',
        name: 'retry',
        message: 'That did not work. Try again with different settings?',
        default: true
      }]);
      if (!retry) {
        console.log(chalk.yellow('  Skipped — configure later with: npm run walkthrough'));
        return;
      }
    }
  }

  // Offered to everyone: local images/narration combine freely with a cloud
  // text provider, and vice versa.
  async stepLocalMedia() {
    const { wanted } = await inquirer.prompt([{
      type: 'confirm',
      name: 'wanted',
      message: 'Do you also run a local image or voice server (Stable Diffusion, ComfyUI, Piper)?',
      default: false
    }]);
    if (!wanted) return;

    const { backendId } = await inquirer.prompt([{
      type: 'list',
      name: 'backendId',
      message: 'Which image backend?',
      choices: [
        ...Object.entries(LOCAL_IMAGE_BACKENDS).map(([value, backend]) => ({ name: backend.label, value })),
        { name: 'Skip images', value: null }
      ]
    }]);

    if (backendId) {
      const backend = LOCAL_IMAGE_BACKENDS[backendId];
      console.log(chalk.gray(`  ${backend.docs}`));
      const { baseURL } = await inquirer.prompt([{
        type: 'input',
        name: 'baseURL',
        message: 'Image server base URL:',
        default: backend.defaultBaseURL
      }]);

      if (isValidBaseURL(baseURL)) {
        const probe = await probeLocalImage(backendId, baseURL);
        if (!probe.ok) {
          console.log(chalk.red(`  ✗ ${probe.error}`));
        } else {
          let model = null;
          if (probe.models.length) {
            ({ model } = await inquirer.prompt([{
              type: 'list', name: 'model', message: 'Checkpoint to use:', choices: probe.models
            }]));
          } else if (backendId === 'comfyui') {
            // ComfyUI cannot run its graph without one
            ({ model } = await inquirer.prompt([{
              type: 'input', name: 'model', message: 'Checkpoint filename:'
            }]));
          }

          // A custom ComfyUI graph is only driven by the agent if it carries the
          // substitution tokens — warn now rather than silently rendering the
          // workflow's own baked-in prompt on every video.
          let workflowPath = null;
          if (backendId === 'comfyui') {
            const answer = await inquirer.prompt([{
              type: 'input',
              name: 'workflowPath',
              message: 'Custom ComfyUI workflow file (press Enter to use the bundled one):'
            }]);
            if (answer.workflowPath && answer.workflowPath.trim()) {
              workflowPath = answer.workflowPath.trim();
              try {
                const custom = JSON.parse(await fs.readFile(workflowPath, 'utf8'));
                if (!workflowUsesTokens(custom)) {
                  console.log(chalk.yellow('  ⚠️  That workflow contains none of the substitution tokens'));
                  console.log(chalk.yellow('     (__PROMPT__, __NEGATIVE__, __WIDTH__, __HEIGHT__, __SEED__, __CKPT__),'));
                  console.log(chalk.yellow('     so every image will use the prompt baked into the file.'));
                }
              } catch (error) {
                console.log(chalk.red(`  ✗ Could not read that workflow: ${error.message}`));
                workflowPath = null;
              }
            }
          }

          this.cm.credentials.localMedia = this.cm.credentials.localMedia || {};
          this.cm.credentials.localMedia.image = {
            backend: backendId,
            baseURL: normalizeBaseURL(baseURL),
            model,
            workflowPath
          };
          await this.cm.saveCredentials();
          console.log(chalk.green('  ✓ Local image backend saved.'));
        }
      } else {
        console.log(chalk.red('  ✗ That is not a valid http:// or https:// URL.'));
      }
    }

    const { wantsTTS } = await inquirer.prompt([{
      type: 'confirm',
      name: 'wantsTTS',
      message: 'Do you have a local voice server with an OpenAI-compatible /audio/speech endpoint?',
      default: false
    }]);
    if (!wantsTTS) return;

    const { baseURL } = await inquirer.prompt([{
      type: 'input',
      name: 'baseURL',
      message: 'Voice server base URL:',
      default: 'http://127.0.0.1:8000/v1'
    }]);

    if (!isValidBaseURL(baseURL)) {
      console.log(chalk.red('  ✗ That is not a valid http:// or https:// URL.'));
      return;
    }

    const probe = await probeLocalTTS(baseURL);
    if (!probe.ok) {
      console.log(chalk.red(`  ✗ ${probe.error}`));
      return;
    }

    const { model, voice } = await inquirer.prompt([
      { type: 'input', name: 'model', message: 'Voice model:', default: probe.models[0] || 'tts-1' },
      { type: 'input', name: 'voice', message: 'Voice name:', default: 'alloy' }
    ]);

    this.cm.credentials.localMedia = this.cm.credentials.localMedia || {};
    this.cm.credentials.localMedia.tts = { baseURL: normalizeBaseURL(baseURL), model, voice };
    await this.cm.saveCredentials();
    console.log(chalk.green('  ✓ Local voice server saved.'));
  }
```

Update `validateAIKey` to take and forward the base URL, and to clear the local env vars too:

```js
  async validateAIKey(guide, apiKey, model, baseURL) {
    // Temporarily clear provider env keys so the test hits exactly what was entered
    const envKeys = [
      ...Object.values(PROVIDERS).map(p => p.envKey),
      'LOCAL_AI_MODEL', 'LOCAL_AI_API_KEY', 'GEMINI_API_KEY'
    ];
    const savedEnv = {};
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    try {
      const service = new AITextService(guide.validationCreds(apiKey, model, baseURL));
      const reply = await service.generateText('Reply with the single word OK.', { maxTokens: 20, temperature: 0 });
      return typeof reply === 'string' && reply.length > 0;
    } catch (error) {
      console.log(chalk.red(`  ✗ ${error.message}`));
      return false;
    } finally {
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = savedEnv[key];
        }
      }
    }
  }
```

Finally, update step 2's intro copy so local is visible before the list — replace the two `console.log` lines in the `else` branch of `stepAIProvider` with:

```js
      console.log(chalk.white('The agent needs one AI service for writing scripts.'));
      console.log(chalk.white('Google Gemini offers free tiers for supported text and TTS usage.'));
      console.log(chalk.white('Or run a model on your own machine with Ollama or LM Studio — free,'));
      console.log(chalk.white('private, and no API key at all.'));
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node test.js 2>&1 | grep -E "Walkthrough Module|Tests passed|Tests failed"`
Expected: PASSED, suite green.

Run: `npm run lint`
Expected: no errors.

Smoke-test the wizard renders (Ctrl-C at the first prompt):
Run: `npm run walkthrough`
Expected: step 2's provider list includes "Ollama (local)", "LM Studio (local)", and "Other local server".

- [ ] **Step 5: Commit**

```bash
git add walkthrough.js test.js
git commit -m "feat: offer local model servers in the guided walkthrough"
```

---

### Task 8: Classic setup wizard support

**Files:**
- Modify: `utils/credential-manager.js` (`setupAIService`, new `setupLocalTextCredentials` and `setupLocalMediaCredentials`, `runSetupWizard`)

**Interfaces:**
- Consumes: `LOCAL_TEXT_RUNTIMES`, `LOCAL_IMAGE_BACKENDS`, probes, `isValidBaseURL`, `normalizeBaseURL` from Task 1.
- Produces: `setupLocalTextCredentials(runtimeId)` and `setupLocalMediaCredentials()` on `CredentialManager`.

- [ ] **Step 1: Add the local options**

There is no new automated test here — this is the interactive classic path, covered indirectly by Task 3's credential assertions. Verification is the manual run in Step 3.

In `utils/credential-manager.js`, extend the require of `./ai-text-service` with a second require:

```js
const {
  LOCAL_TEXT_RUNTIMES,
  LOCAL_IMAGE_BACKENDS,
  isValidBaseURL,
  normalizeBaseURL,
  probeLocalText,
  probeLocalImage,
  probeLocalTTS
} = require('./local-providers');
```

Add these choices to `setupAIService`'s list, after the GLM entry:

```js
          { name: 'Local — Ollama (no API key, runs on your machine)', value: 'ollama' },
          { name: 'Local — LM Studio', value: 'lmstudio' },
          { name: 'Local — other OpenAI-compatible server', value: 'custom' },
```

And these cases to its switch:

```js
      case 'ollama':
      case 'lmstudio':
      case 'custom':
        return await this.setupLocalTextCredentials(service);
```

Add the two methods after `setupGLMCredentials`:

```js
  // Locally hosted text model (Ollama, LM Studio, llama.cpp, vLLM, ...)
  async setupLocalTextCredentials(runtimeId) {
    const runtime = LOCAL_TEXT_RUNTIMES[runtimeId];
    console.log(chalk.cyan(`\n${runtime.label}`));
    console.log(chalk.gray(runtime.docs));

    const { baseURL } = await inquirer.prompt([
      {
        type: 'input',
        name: 'baseURL',
        message: 'Base URL of your local server:',
        default: runtime.defaultBaseURL || undefined,
        validate: input => isValidBaseURL(input) || 'Enter a valid http:// or https:// URL'
      }
    ]);

    const { apiKey } = await inquirer.prompt([
      {
        type: 'password',
        name: 'apiKey',
        mask: '*',
        message: 'Bearer token (press Enter if your server does not need one):'
      }
    ]);

    console.log(chalk.gray('Asking the server which models it has...'));
    const probe = await probeLocalText(baseURL, apiKey.trim());

    let model;
    if (probe.ok && probe.models.length) {
      ({ model } = await inquirer.prompt([
        { type: 'list', name: 'model', message: 'Select a model:', choices: probe.models }
      ]));
    } else {
      if (!probe.ok) console.log(chalk.yellow(`⚠️  ${probe.error}`));
      ({ model } = await inquirer.prompt([
        {
          type: 'input',
          name: 'model',
          message: 'Model name to request:',
          validate: input => input.length > 0 || 'A model name is required'
        }
      ]));
    }

    this.credentials.aiProvider = {
      provider: runtimeId,
      baseURL: normalizeBaseURL(baseURL),
      apiKey: apiKey.trim(),
      model
    };

    await this.saveCredentials();
    console.log(chalk.green('✅ Local model server configured successfully!'));
  }

  // Locally hosted image and narration backends. Optional, and independent of
  // whichever provider generates text.
  async setupLocalMediaCredentials() {
    const { configure } = await inquirer.prompt([
      {
        type: 'confirm',
        name: 'configure',
        message: 'Configure a local image or voice server?',
        default: false
      }
    ]);
    if (!configure) return;

    const { backendId } = await inquirer.prompt([
      {
        type: 'list',
        name: 'backendId',
        message: 'Local image backend:',
        choices: [
          ...Object.entries(LOCAL_IMAGE_BACKENDS).map(([value, backend]) => ({ name: backend.label, value })),
          { name: 'Skip images', value: null }
        ]
      }
    ]);

    if (backendId) {
      const backend = LOCAL_IMAGE_BACKENDS[backendId];
      console.log(chalk.gray(backend.docs));

      const { baseURL } = await inquirer.prompt([
        {
          type: 'input',
          name: 'baseURL',
          message: 'Image server base URL:',
          default: backend.defaultBaseURL,
          validate: input => isValidBaseURL(input) || 'Enter a valid http:// or https:// URL'
        }
      ]);

      const probe = await probeLocalImage(backendId, baseURL);
      if (!probe.ok) console.log(chalk.yellow(`⚠️  ${probe.error}`));

      let model = null;
      if (probe.models.length) {
        ({ model } = await inquirer.prompt([
          { type: 'list', name: 'model', message: 'Checkpoint:', choices: probe.models }
        ]));
      } else if (backendId === 'comfyui') {
        ({ model } = await inquirer.prompt([
          {
            type: 'input',
            name: 'model',
            message: 'Checkpoint filename (ComfyUI requires one):',
            validate: input => input.length > 0 || 'A checkpoint filename is required'
          }
        ]));
      }

      this.credentials.localMedia = this.credentials.localMedia || {};
      this.credentials.localMedia.image = { backend: backendId, baseURL: normalizeBaseURL(baseURL), model };
      await this.saveCredentials();
      console.log(chalk.green('✅ Local image backend configured!'));
    }

    const { configureTTS } = await inquirer.prompt([
      {
        type: 'confirm',
        name: 'configureTTS',
        message: 'Configure a local voice server (OpenAI-compatible /audio/speech)?',
        default: false
      }
    ]);
    if (!configureTTS) return;

    const answers = await inquirer.prompt([
      {
        type: 'input',
        name: 'baseURL',
        message: 'Voice server base URL:',
        default: 'http://127.0.0.1:8000/v1',
        validate: input => isValidBaseURL(input) || 'Enter a valid http:// or https:// URL'
      },
      { type: 'input', name: 'model', message: 'Voice model:', default: 'tts-1' },
      { type: 'input', name: 'voice', message: 'Voice name:', default: 'alloy' }
    ]);

    const ttsProbe = await probeLocalTTS(answers.baseURL);
    if (!ttsProbe.ok) console.log(chalk.yellow(`⚠️  ${ttsProbe.error}`));

    this.credentials.localMedia = this.credentials.localMedia || {};
    this.credentials.localMedia.tts = {
      baseURL: normalizeBaseURL(answers.baseURL),
      model: answers.model,
      voice: answers.voice
    };

    await this.saveCredentials();
    console.log(chalk.green('✅ Local voice server configured!'));
  }
```

Add a step to `runSetupWizard`'s `setupSteps`, between the AI service and TTS entries:

```js
      { name: '🖥️  Local Image/Voice Servers (optional)', action: () => this.setupLocalMediaCredentials() },
```

- [ ] **Step 2: Run the suite to confirm nothing regressed**

Run: `npm test 2>&1 | tail -20`
Expected: all tests PASSED.

Run: `npm run lint`
Expected: no errors.

- [ ] **Step 3: Verify the wizard interactively**

Run: `npm run credentials:setup`
Expected: the AI service list shows the three local options; picking "Local — Ollama" prompts for a base URL defaulted to `http://localhost:11434/v1`. Ctrl-C to exit without saving.

- [ ] **Step 4: Commit**

```bash
git add utils/credential-manager.js
git commit -m "feat: offer local model servers in the classic setup wizard"
```

---

### Task 9: Readiness checks and documentation

**Files:**
- Modify: `utils/production-readiness-service.js` (`probeImage`, remediation text)
- Modify: `.env.example`, `config/credentials.example.json`, `README.md`, `CHANGELOG.md`

**Interfaces:**
- Consumes: `AIVideoGenerator.localImage` from Task 4.
- Produces: nothing new for later tasks.

- [ ] **Step 1: Fix the readiness gate**

In `utils/production-readiness-service.js`, in `probeImage`, replace the guard and its message:

```js
    if (!generator.openai && !generator.gemini && !generator.localImage) {
      return { status: 'warning', message: 'No AI image provider is configured; gradient visuals will be used.', remediation: 'Configure OpenAI, Gemini, or a local image backend (Stable Diffusion WebUI, ComfyUI) if generated visuals are required.' };
    }
```

In the remediation map near the bottom of the file, update the `image_provider` entry:

```js
      image_provider: 'Verify paid image access, configure a local image backend, or rely on the built-in gradient visual fallback.',
```

Also update `text_provider` so its advice covers local setups:

```js
      text_provider: 'Run npm run walkthrough, verify the selected model, and confirm provider credits, quota, or that your local server is running.',
```

- [ ] **Step 2: Verify the readiness gate test still passes**

Run: `node test.js 2>&1 | grep -E "Production Readiness Gate|Tests passed|Tests failed"`
Expected: PASSED.

- [ ] **Step 3: Document the environment variables**

In `.env.example`, add after the Gemini media generation block:

```
# ── Locally hosted models (no API key, no per-request cost) ────────────────
# Text: any OpenAI-compatible server (Ollama, LM Studio, llama.cpp, vLLM, LocalAI).
# Setting LOCAL_AI_BASE_URL is enough to select a local text provider, and it
# takes precedence over cloud keys found in this file.
# LOCAL_AI_BASE_URL=http://localhost:11434/v1
# LOCAL_AI_MODEL=llama3.3:70b
# LOCAL_AI_API_KEY=

# Images: sdwebui (Automatic1111/Forge) | comfyui | openai-compat (LocalAI)
# LOCAL_IMAGE_BACKEND=sdwebui
# LOCAL_IMAGE_BASE_URL=http://127.0.0.1:7860
# LOCAL_IMAGE_MODEL=sd_xl_base_1.0.safetensors
# LOCAL_IMAGE_SIZE=1344x768
# LOCAL_IMAGE_STEPS=30
# LOCAL_IMAGE_CFG_SCALE=7
# LOCAL_IMAGE_NEGATIVE_PROMPT=
# LOCAL_IMAGE_TIMEOUT_MS=300000
# COMFYUI_WORKFLOW_PATH=

# Narration: any server exposing POST /v1/audio/speech
# LOCAL_TTS_BASE_URL=http://127.0.0.1:8000/v1
# LOCAL_TTS_MODEL=tts-1
# LOCAL_TTS_VOICE=alloy
```

- [ ] **Step 4: Document the credentials shape**

In `config/credentials.example.json`, add a `localMedia` block after the `openai` block:

```json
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
  },
```

Verify it is still valid JSON:
Run: `node -e "require('./config/credentials.example.json'); console.log('valid')"`
Expected: `valid`

- [ ] **Step 5: Write the README section**

Add to `README.md`, immediately after the existing AI provider section:

```markdown
### Using locally hosted models

You can run the whole pipeline on your own hardware — no API key, no per-request
cost, and nothing leaving your machine. Pick a local option during
`npm run walkthrough` and the wizard probes your server and lists the models you
already have installed.

**Text** — any server speaking the OpenAI chat-completions API:

| Runtime | Default base URL |
| --- | --- |
| Ollama | `http://localhost:11434/v1` |
| LM Studio | `http://localhost:1234/v1` |
| llama.cpp / vLLM / LocalAI / TGI | you supply the URL |

**Images** — Stable Diffusion WebUI (Automatic1111, Forge, reForge) via
`/sdapi/v1/txt2img`, ComfyUI via a bundled txt2img workflow, or any
OpenAI-compatible `/v1/images/generations` endpoint.

**Narration** — any server exposing `/v1/audio/speech`, such as
openedai-speech or Kokoro-FastAPI.

Each capability is chosen independently, so local text with cloud images (or the
reverse) is a supported setup. When a local backend is configured it is tried
first; if it fails, the agent falls back to whatever cloud providers you have
configured.

**Bringing your own ComfyUI workflow:** export it with *Save (API Format)*, paste
the tokens `__PROMPT__`, `__NEGATIVE__`, `__WIDTH__`, `__HEIGHT__`, `__SEED__`,
and `__CKPT__` into the fields you want the agent to drive, and point
`COMFYUI_WORKFLOW_PATH` at the file. Tokens the agent does not find are simply
left alone.

Local generation is slower than cloud. A ComfyUI job has a 300-second default
timeout, adjustable with `LOCAL_IMAGE_TIMEOUT_MS`.
```

- [ ] **Step 6: Add the changelog entry**

At the top of `CHANGELOG.md`, following the existing format:

```markdown
## Unreleased

### Added
- Locally hosted models as first-class providers. Text generation against any
  OpenAI-compatible server (Ollama and LM Studio presets, plus a custom URL),
  images through Stable Diffusion WebUI, ComfyUI, or a local
  `/v1/images/generations` endpoint, and narration through a local
  `/v1/audio/speech` endpoint. Both setup wizards probe the server and list the
  models you have installed. Each capability is selected independently, so local
  and cloud providers can be mixed.
```

- [ ] **Step 7: Run the full suite and lint**

Run: `npm test 2>&1 | tail -20`
Expected: all tests PASSED.

Run: `npm run lint`
Expected: no errors.

- [ ] **Step 8: Commit**

```bash
git add utils/production-readiness-service.js .env.example config/credentials.example.json README.md CHANGELOG.md
git commit -m "docs: document locally hosted model configuration"
```

---

## Manual verification (optional, needs a real local server)

Neither of these is required for the plan to be complete — the automated suite
covers the protocol handling — but they are the cheapest end-to-end confidence:

```bash
# Text, with Ollama
ollama serve &
ollama pull llama3.2
LOCAL_AI_BASE_URL=http://localhost:11434/v1 LOCAL_AI_MODEL=llama3.2 npm run agent:strategy

# Images, with SD WebUI running with --api
LOCAL_IMAGE_BACKEND=sdwebui LOCAL_IMAGE_BASE_URL=http://127.0.0.1:7860 \
  LOCAL_IMAGE_MODEL=<your-checkpoint> node -e "
    const { AIVideoGenerator } = require('./utils/ai-video-generator');
    new AIVideoGenerator({}).generateImage('a red circle', './temp/local-test.png')
      .then(p => console.log('wrote', p));
  "
```
