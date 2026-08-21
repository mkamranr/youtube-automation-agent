const axios = require('axios');
const fs = require('fs').promises;
const path = require('path');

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
const DEFAULT_IMAGE_WIDTH = 1344;   // SDXL-native 16:9
const DEFAULT_IMAGE_HEIGHT = 768;
const DEFAULT_IMAGE_STEPS = 30;
const DEFAULT_IMAGE_CFG_SCALE = 7;
const DEFAULT_SD_SAMPLER = 'DPM++ 2M';
const DEFAULT_JOB_TIMEOUT_MS = 300000;
const COMFY_TOKENS = ['__PROMPT__', '__NEGATIVE__', '__WIDTH__', '__HEIGHT__', '__SEED__', '__CKPT__'];
const COMFY_POLL_INTERVAL_MS = 1500;
const COMFY_TOKEN_PATTERN = /__(?:PROMPT|NEGATIVE|WIDTH|HEIGHT|SEED|CKPT)__/g;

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

async function generateLocalImage(config, prompt, outputPath, http = axios) {
  if (!config || !config.baseURL) throw new Error('No local image backend is configured');

  switch (config.backend) {
    case 'sdwebui':
      return generateSDWebUIImage(config, prompt, outputPath, http);
    case 'comfyui':
      return generateComfyUIImage(config, prompt, outputPath, http);
    case 'openai-compat':
      return generateOpenAICompatImage(config, prompt, outputPath, http);
    default:
      throw new Error(`Unknown local image backend "${config.backend}"`);
  }
}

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

module.exports = {
  LOCAL_TEXT_RUNTIMES,
  LOCAL_IMAGE_BACKENDS,
  DEFAULT_LOCAL_TEXT_API_KEY,
  normalizeBaseURL,
  isValidBaseURL,
  describeProbeError,
  probeLocalText,
  probeLocalImage,
  probeLocalTTS,
  resolveLocalImageConfig,
  generateLocalImage,
  resolveLocalTTSConfig,
  generateLocalTTS,
  writeBase64Image,
  COMFY_TOKENS,
  patchComfyWorkflow,
  workflowUsesTokens
};
