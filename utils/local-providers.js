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
