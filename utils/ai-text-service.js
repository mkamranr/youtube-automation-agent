const OpenAI = require('openai');
const { Logger } = require('./logger');
const {
  LOCAL_TEXT_RUNTIMES,
  DEFAULT_LOCAL_TEXT_API_KEY,
  normalizeBaseURL
} = require('./local-providers');

const GEMINI_MODELS = [
  'gemini-3.7-flash',
  'gemini-3.1-pro-preview',
  'gemini-3.5-flash-lite',
];
const GEMINI_DEFAULT_MODEL = GEMINI_MODELS[0];

const PROVIDERS = {
  openai: {
    name: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5.6',
    models: ['gpt-5.6', 'gpt-5.6-terra', 'gpt-5.6-luna'],
    envKey: 'OPENAI_API_KEY',
  },
  openrouter: {
    name: 'OpenRouter',
    baseURL: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-5.6-sol',
    models: ['openai/gpt-5.6-sol', 'anthropic/claude-fable-5', 'google/gemini-3.7-flash', 'moonshotai/kimi-k3', 'z-ai/glm-5.3'],
    envKey: 'OPENROUTER_API_KEY',
  },
  kimi: {
    name: 'Kimi (Moonshot AI)',
    baseURL: 'https://api.moonshot.ai/v1',
    defaultModel: 'kimi-k3',
    models: ['kimi-k3', 'kimi-k2.7-code', 'kimi-k2.6'],
    envKey: 'MOONSHOT_API_KEY',
  },
  mimo: {
    name: 'MiMo (Xiaomi)',
    baseURL: 'https://api.xiaomimimo.com/v1',
    defaultModel: 'mimo-v2.5-pro',
    models: ['mimo-v2.5-pro', 'mimo-v2.5'],
    envKey: 'MIMO_API_KEY',
  },
  glm: {
    name: 'GLM (Zhipu AI)',
    baseURL: 'https://api.z.ai/api/paas/v4/',
    defaultModel: 'glm-5.3',
    models: ['glm-5.3', 'glm-5.2', 'glm-5.1'],
    envKey: 'GLM_API_KEY',
  },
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
};

class AITextService {
  constructor(credentials = {}) {
    this.logger = new Logger('AITextService');
    this.client = null;
    this.gemini = null;
    this.model = null;
    this.providerName = null;
    this.tokenParam = null;
    this.baseURL = null;

    this._init(credentials);
  }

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

  _initOpenAICompatible(preset, apiKey, model, baseURL) {
    const resolvedBaseURL = baseURL || preset.baseURL;
    this.client = new OpenAI({ apiKey, baseURL: resolvedBaseURL });
    this.model = model || preset.defaultModel;
    this.providerName = preset.name;
    this.tokenParam = preset.tokenParam || 'max_completion_tokens';
    this.baseURL = resolvedBaseURL;
    this.logger.info(`${preset.name} initialized (model: ${this.model || 'server default'})`);
  }

  _initGemini(apiKey, model) {
    try {
      const { GoogleGenAI } = require('@google/genai');
      this.gemini = new GoogleGenAI({ apiKey });
      this.model = model || GEMINI_DEFAULT_MODEL;
      this.providerName = 'Google Gemini';
      this.logger.info(`Gemini initialized (model: ${this.model})`);
    } catch (error) {
      this.logger.error('Failed to initialize Gemini:', error.message);
    }
  }

  async generateText(prompt, options = {}) {
    const model = options.model || this.model;
    const maxTokens = options.maxTokens || 2048;
    const temperature = options.temperature ?? 0.7;

    if (this.gemini) {
      const config = { maxOutputTokens: maxTokens };
      if (!/^gemini-3\.(?:[5-9]|\d{2,})-/.test(model)) config.temperature = temperature;
      const response = await this.gemini.models.generateContent({
        model,
        contents: prompt,
        config,
      });
      const text = response && response.text;
      if (typeof text !== 'string' || !text.trim()) {
        throw new Error(
          `${this.providerName} returned an empty response. Check the API key and model quota — free-tier Gemini keys are rate-limited and can return empty output.`
        );
      }
      return text;
    }

    if (!this.client) {
      throw new Error('No AI text provider configured');
    }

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
  }

  _extractContent(response) {
    const content =
      response &&
      response.choices &&
      response.choices[0] &&
      response.choices[0].message
        ? response.choices[0].message.content
        : null;

    if (typeof content !== 'string' || !content.trim()) {
      // A null/empty body used to surface as cryptic "Unexpected end of JSON input"
      // in the agents' JSON parsers. Report the real cause instead.
      throw new Error(
        `${this.providerName} returned an empty response. Check the API key and model quota.`
      );
    }
    return content;
  }

  isAvailable() {
    return !!(this.client || this.gemini);
  }
}

module.exports = { AITextService, PROVIDERS, GEMINI_MODELS, GEMINI_DEFAULT_MODEL };
