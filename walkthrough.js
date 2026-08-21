require('dotenv').config();

const inquirer = require('inquirer');
const chalk = require('chalk');
const fs = require('fs').promises;
const path = require('path');
const { exec } = require('child_process');
const { CredentialManager } = require('./utils/credential-manager');
const {
  AITextService,
  PROVIDERS,
  GEMINI_MODELS,
  GEMINI_DEFAULT_MODEL
} = require('./utils/ai-text-service');
const { Database } = require('./database/db');
const { checkFFmpeg, ffmpegInstallHint } = require('./utils/ffmpeg');
const {
  LOCAL_TEXT_RUNTIMES,
  LOCAL_IMAGE_BACKENDS,
  isValidBaseURL,
  normalizeBaseURL,
  probeLocalText,
  probeLocalImage,
  probeLocalTTS,
  resolveLocalImageConfig,
  resolveLocalTTSConfig,
  workflowUsesTokens
} = require('./utils/local-providers');

// Everything a beginner needs to know about each provider, in one place
const AI_PROVIDER_GUIDE = {
  gemini: {
    label: 'Google Gemini — free text/TTS tiers; paid AI images',
    keyUrl: 'https://aistudio.google.com/apikey',
    keyHint: 'starts with "AIza"',
    instructions: [
      'Sign in with any Google account',
      'Click "Create API key"',
      'Copy the key it shows you'
    ],
    models: [...GEMINI_MODELS],
    defaultModel: GEMINI_DEFAULT_MODEL,
    covers: 'scripts + voice narration on supported free tiers; AI images require paid access',
    save(credentials, apiKey, model) {
      credentials.gemini = { apiKey, model };
    },
    validationCreds: (apiKey, model) => ({ gemini: { apiKey, model } })
  },
  openai: {
    label: 'OpenAI — paid text, image, and voice models',
    keyUrl: 'https://platform.openai.com/api-keys',
    keyHint: 'starts with "sk-"',
    instructions: [
      'Sign in (or create an account) and add billing',
      'Click "Create new secret key"',
      'Copy the key — it is shown only once'
    ],
    models: [...PROVIDERS.openai.models],
    defaultModel: PROVIDERS.openai.defaultModel,
    covers: 'scripts + images + voice narration',
    save(credentials, apiKey, model) {
      credentials.openai = { apiKey, model };
    },
    validationCreds: (apiKey, model) => ({ aiProvider: { provider: 'openai', apiKey, model } })
  },
  openrouter: {
    label: 'OpenRouter — one key, 400+ models (pay per use)',
    keyUrl: 'https://openrouter.ai/keys',
    keyHint: 'starts with "sk-or-"',
    instructions: [
      'Sign in and add a few dollars of credit',
      'Create a key and copy it'
    ],
    models: [...PROVIDERS.openrouter.models],
    defaultModel: 'google/gemini-3.7-flash',
    covers: 'scripts only (add a Gemini or OpenAI key for images/voice)',
    save(credentials, apiKey, model) {
      credentials.aiProvider = { provider: 'openrouter', apiKey, model };
    },
    validationCreds: (apiKey, model) => ({ aiProvider: { provider: 'openrouter', apiKey, model } })
  },
  kimi: {
    label: 'Kimi (Moonshot AI) — K3 and K2 family text models',
    keyUrl: 'https://platform.kimi.ai',
    keyHint: 'from the Moonshot platform console',
    instructions: ['Create an account', 'Open the API keys page and create a key'],
    models: [...PROVIDERS.kimi.models],
    defaultModel: PROVIDERS.kimi.defaultModel,
    covers: 'scripts only (add a Gemini or OpenAI key for images/voice)',
    save(credentials, apiKey, model) {
      credentials.aiProvider = { provider: 'kimi', apiKey, model };
    },
    validationCreds: (apiKey, model) => ({ aiProvider: { provider: 'kimi', apiKey, model } })
  },
  mimo: {
    label: 'MiMo (Xiaomi) — competitive pricing',
    keyUrl: 'https://mimo.mi.com',
    keyHint: 'from the MiMo console',
    instructions: ['Create an account', 'Create an API key in the console'],
    models: [...PROVIDERS.mimo.models],
    defaultModel: PROVIDERS.mimo.defaultModel,
    covers: 'scripts only (add a Gemini or OpenAI key for images/voice)',
    save(credentials, apiKey, model) {
      credentials.aiProvider = { provider: 'mimo', apiKey, model };
    },
    validationCreds: (apiKey, model) => ({ aiProvider: { provider: 'mimo', apiKey, model } })
  },
  glm: {
    label: 'GLM (Zhipu AI) — GLM-5 family text models',
    keyUrl: 'https://z.ai',
    keyHint: 'from the Z.ai console',
    instructions: ['Create an account', 'Create an API key in the console'],
    models: [...PROVIDERS.glm.models],
    defaultModel: PROVIDERS.glm.defaultModel,
    covers: 'scripts only (add a Gemini or OpenAI key for images/voice)',
    save(credentials, apiKey, model) {
      credentials.aiProvider = { provider: 'glm', apiKey, model };
    },
    validationCreds: (apiKey, model) => ({ aiProvider: { provider: 'glm', apiKey, model } })
  },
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
};

class SetupWalkthrough {
  constructor() {
    this.cm = new CredentialManager();
    this.totalSteps = 5;
  }

  header(step, title) {
    console.log(chalk.cyan.bold(`\n━━━ Step ${step} of ${this.totalSteps}: ${title} `.padEnd(62, '━')));
  }

  openBrowser(url) {
    const commands = {
      win32: `start "" "${url}"`,
      darwin: `open "${url}"`,
      linux: `xdg-open "${url}"`
    };
    const command = commands[process.platform];
    if (command) {
      exec(command, () => {}); // best effort — the URL is printed either way
    }
  }

  async run() {
    console.log(chalk.cyan.bold('\n🧭 YouTube Automation Agent — Guided Walkthrough'));
    console.log(chalk.gray('═'.repeat(60)));
    console.log(chalk.white('This takes about 10–15 minutes and explains everything as you go.'));
    console.log(chalk.white('Every step can be skipped and finished later — your progress is'));
    console.log(chalk.white('saved after each step. Re-run any time with: ') + chalk.cyan('npm run walkthrough'));

    await this.cm.loadCredentials();
    await this.cm.loadTokens();

    try {
      await this.stepSystemCheck();
      await this.stepAIProvider();
      await this.stepYouTube();
      await this.stepChannelBasics();
      await this.stepFinish();
    } catch (error) {
      if (error && (error.isTtyError || /User force closed/i.test(error.message || ''))) {
        console.log(chalk.yellow('\n\n👋 No problem — everything you completed is saved.'));
        console.log(chalk.cyan('Pick up where you left off with: npm run walkthrough'));
        return;
      }
      throw error;
    }
  }

  // ── Step 1: environment ────────────────────────────────────────────────
  async stepSystemCheck() {
    this.header(1, 'Checking your system');

    const nodeMajor = parseInt(process.versions.node.split('.')[0], 10);
    console.log(nodeMajor >= 18
      ? chalk.green(`  ✓ Node.js ${process.versions.node}`)
      : chalk.red(`  ✗ Node.js ${process.versions.node} — version 18+ is required (https://nodejs.org)`));

    const ffmpegOk = await checkFFmpeg();
    console.log(ffmpegOk
      ? chalk.green('  ✓ FFmpeg (video assembly)')
      : chalk.yellow(`  ✗ FFmpeg — ${ffmpegInstallHint()}`));

    const directories = [
      'config', 'logs', 'data', 'data/production', 'data/assets', 'data/videos',
      'data/audio', 'data/scripts', 'data/captions', 'temp/processing', 'uploads/thumbnails'
    ];
    for (const dir of directories) {
      await fs.mkdir(path.join(__dirname, dir), { recursive: true });
    }
    console.log(chalk.green('  ✓ Project folders'));

    const db = new Database();
    await db.initialize();
    await db.close();
    console.log(chalk.green('  ✓ Database'));

    // Create .env from a minimal template if the user doesn't have one yet
    try {
      await fs.access(path.join(__dirname, '.env'));
      console.log(chalk.green('  ✓ .env file'));
    } catch (error) {
      await fs.writeFile(path.join(__dirname, '.env'), [
        '# Created by the guided walkthrough — see .env.example for every option',
        'NODE_ENV=production',
        'PORT=3456',
        'LOG_LEVEL=info',
        'DEFAULT_PRIVACY_STATUS=private',
        ''
      ].join('\n'));
      console.log(chalk.green('  ✓ .env file created'));
    }
  }

  // ── Step 2: AI provider ────────────────────────────────────────────────
  async stepAIProvider() {
    this.header(2, 'Your AI provider (writes scripts, makes images & narration)');

    if (this.cm.hasAITextProvider()) {
      const { redo } = await inquirer.prompt([{
        type: 'confirm',
        name: 'redo',
        message: 'An AI provider is already configured. Set up a different one?',
        default: false
      }]);
      if (!redo) {
        await this.stepLocalMedia();
        return;
      }
    } else {
      console.log(chalk.white('The agent needs one AI service for writing scripts.'));
      console.log(chalk.white('Google Gemini offers free tiers for supported text and TTS usage.'));
      console.log(chalk.white('Or run a model on your own machine with Ollama or LM Studio — free,'));
      console.log(chalk.white('private, and no API key at all.'));
    }

    const { providerId } = await inquirer.prompt([{
      type: 'list',
      name: 'providerId',
      message: 'Which AI provider do you want to use?',
      choices: Object.entries(AI_PROVIDER_GUIDE).map(([value, guide]) => ({ name: guide.label, value }))
    }]);

    const guide = AI_PROVIDER_GUIDE[providerId];

    if (guide.kind === 'local') {
      await this.promptLocalTextProvider(guide);
    } else {
      await this.promptCloudTextProvider(guide);
    }

    await this.stepLocalMedia();
  }

  async promptCloudTextProvider(guide) {
    console.log(chalk.cyan(`\nHow to get your key (${guide.keyHint}):`));
    guide.instructions.forEach((line, i) => console.log(chalk.white(`  ${i + 1}. ${line}`)));
    console.log(chalk.white(`  → ${chalk.blue(guide.keyUrl)} (opening in your browser)`));
    console.log(chalk.gray(`  This key covers: ${guide.covers}`));
    this.openBrowser(guide.keyUrl);

    while (true) {
      const { apiKey } = await inquirer.prompt([{
        type: 'password',
        name: 'apiKey',
        mask: '*',
        message: 'Paste your API key (or leave empty to skip this step):'
      }]);

      if (!apiKey.trim()) {
        console.log(chalk.yellow('  Skipped — configure later with: npm run walkthrough'));
        return;
      }

      const { model } = await inquirer.prompt([{
        type: 'list',
        name: 'model',
        message: 'Model to use:',
        choices: guide.models,
        default: guide.defaultModel
      }]);

      console.log(chalk.gray('  Testing your key with a tiny request...'));
      const ok = await this.validateAIKey(guide, apiKey.trim(), model);

      if (ok) {
        guide.save(this.cm.credentials, apiKey.trim(), model);
        await this.cm.saveCredentials();
        console.log(chalk.green('  ✓ Key works! Saved.'));
        return;
      }

      const { retry } = await inquirer.prompt([{
        type: 'confirm',
        name: 'retry',
        message: 'That key didn\'t work. Try pasting it again?',
        default: true
      }]);
      if (!retry) {
        console.log(chalk.yellow('  Skipped — configure later with: npm run walkthrough'));
        return;
      }
    }
  }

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
    const existing = this.cm.credentials.localMedia || {};

    const { wanted } = await inquirer.prompt([{
      type: 'confirm',
      name: 'wanted',
      message: 'Do you also run a local image or voice server (Stable Diffusion, ComfyUI, Piper)?',
      default: false
    }]);

    if (!wanted) {
      // "No" has to be able to undo an earlier "yes": local media always wins
      // over cloud keys, so otherwise the only way back is editing credentials.json.
      if (existing.image || existing.tts) {
        const { remove } = await inquirer.prompt([{
          type: 'confirm',
          name: 'remove',
          message: 'A local image/voice server is saved. Remove it and use cloud providers instead?',
          default: false
        }]);
        if (remove) {
          delete this.cm.credentials.localMedia;
          await this.cm.saveCredentials();
          console.log(chalk.green('  ✓ Local media configuration removed.'));
        }
      }
      return;
    }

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

      if (!isValidBaseURL(baseURL)) {
        console.log(chalk.red('  ✗ That is not a valid http:// or https:// URL.'));
      } else {
        const probe = await probeLocalImage(backendId, baseURL);
        let proceed = true;
        if (!probe.ok) {
          console.log(chalk.red(`  ✗ ${probe.error}`));
          // A probe is discovery, not a requirement — a backend that does not
          // expose a model list still renders through its generation endpoint.
          ({ proceed } = await inquirer.prompt([{
            type: 'confirm',
            name: 'proceed',
            message: 'Save this image server anyway?',
            default: false
          }]));
        }

        if (proceed) {
          let model = null;
          if (probe.models.length) {
            ({ model } = await inquirer.prompt([{
              type: 'list', name: 'model', message: 'Checkpoint to use:', choices: probe.models
            }]));
          } else if (backendId === 'comfyui') {
            // ComfyUI cannot run its graph without one
            ({ model } = await inquirer.prompt([{
              type: 'input',
              name: 'model',
              message: 'Checkpoint filename:',
              validate: input => input.trim().length > 0 || 'A checkpoint filename is required'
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

          // Merge, never replace: width/height/steps/cfgScale/negativePrompt/
          // sampler are hand-tuned in credentials.json and this wizard never asks
          // for them, so switching checkpoints must not revert them.
          const savedImage = (this.cm.credentials.localMedia && this.cm.credentials.localMedia.image) || {};
          this.cm.credentials.localMedia = this.cm.credentials.localMedia || {};
          this.cm.credentials.localMedia.image = {
            ...savedImage,
            backend: backendId,
            baseURL: normalizeBaseURL(baseURL),
            // Only override what was actually collected
            ...(model ? { model: model.trim() } : {}),
            ...(backendId === 'comfyui' ? { workflowPath } : {})
          };
          await this.cm.saveCredentials();
          console.log(chalk.green('  ✓ Local image backend saved.'));
        }
      }
    } else if (existing.image) {
      const { removeImage } = await inquirer.prompt([{
        type: 'confirm',
        name: 'removeImage',
        message: 'Remove the saved local image backend?',
        default: false
      }]);
      if (removeImage) {
        delete this.cm.credentials.localMedia.image;
        await this.cm.saveCredentials();
        console.log(chalk.green('  ✓ Local image backend removed.'));
      }
    }

    const { wantsTTS } = await inquirer.prompt([{
      type: 'confirm',
      name: 'wantsTTS',
      message: 'Do you have a local voice server with an OpenAI-compatible /audio/speech endpoint?',
      default: false
    }]);

    if (!wantsTTS) {
      if (existing.tts) {
        const { removeTTS } = await inquirer.prompt([{
          type: 'confirm',
          name: 'removeTTS',
          message: 'Remove the saved local voice server?',
          default: false
        }]);
        if (removeTTS) {
          delete this.cm.credentials.localMedia.tts;
          await this.cm.saveCredentials();
          console.log(chalk.green('  ✓ Local voice server removed.'));
        }
      }
      return;
    }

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
      // Narration only needs POST /audio/speech; GET /models is a discovery
      // convenience that several voice servers never implement.
      const { proceed } = await inquirer.prompt([{
        type: 'confirm',
        name: 'proceed',
        message: 'Save this voice server anyway?',
        default: false
      }]);
      if (!proceed) return;
    }

    const { model, voice } = await inquirer.prompt([
      { type: 'input', name: 'model', message: 'Voice model:', default: probe.models[0] || 'tts-1' },
      { type: 'input', name: 'voice', message: 'Voice name:', default: 'alloy' }
    ]);

    const savedTTS = (this.cm.credentials.localMedia && this.cm.credentials.localMedia.tts) || {};
    this.cm.credentials.localMedia = this.cm.credentials.localMedia || {};
    this.cm.credentials.localMedia.tts = {
      ...savedTTS,
      baseURL: normalizeBaseURL(baseURL),
      model,
      voice
    };
    await this.cm.saveCredentials();
    console.log(chalk.green('  ✓ Local voice server saved.'));
  }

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

  // ── Step 3: YouTube ────────────────────────────────────────────────────
  async stepYouTube() {
    this.header(3, 'Connecting your YouTube channel');

    if (this.cm.credentials.youtube && this.cm.tokens.youtube) {
      const { redo } = await inquirer.prompt([{
        type: 'confirm',
        name: 'redo',
        message: 'YouTube is already connected. Reconnect?',
        default: false
      }]);
      if (!redo) return;
    } else {
      console.log(chalk.white('This lets the agent upload to your channel. It\'s the fiddliest step,'));
      console.log(chalk.white('but it\'s free and you only do it once. You can also skip it — videos'));
      console.log(chalk.white('will still be generated locally in data/videos/.'));
    }

    const { action } = await inquirer.prompt([{
      type: 'list',
      name: 'action',
      message: 'How do you want to proceed?',
      choices: [
        { name: '🧭 Walk me through creating the Google credentials (~5 min)', value: 'guided' },
        { name: '⚡ I already have a Client ID and Client Secret', value: 'have' },
        { name: '⏭️  Skip for now', value: 'skip' }
      ]
    }]);

    if (action === 'skip') {
      console.log(chalk.yellow('  Skipped — connect later with: npm run walkthrough'));
      return;
    }

    if (action === 'guided') {
      console.log(chalk.cyan('\nDo this in the browser tab that just opened:'));
      console.log(chalk.white('  1. Create a project (any name) — top bar → "New project"'));
      console.log(chalk.white('  2. Menu → "APIs & Services" → "Library" → search "YouTube Data API v3" → Enable'));
      console.log(chalk.white('  3. "APIs & Services" → "OAuth consent screen" → External → fill the 3 required'));
      console.log(chalk.white('     fields → add YOUR OWN email under "Test users"'));
      console.log(chalk.white('  4. "APIs & Services" → "Credentials" → "Create credentials" → "OAuth client ID"'));
      console.log(chalk.white('     → Application type: "Desktop app"'));
      console.log(chalk.white('  5. Copy the Client ID and Client Secret it shows you'));
      console.log(chalk.white(`  → ${chalk.blue('https://console.cloud.google.com/')}`));
      this.openBrowser('https://console.cloud.google.com/');
    }

    const answers = await inquirer.prompt([
      {
        type: 'input',
        name: 'clientId',
        message: 'Paste your Client ID (ends in .apps.googleusercontent.com, empty to skip):'
      },
      {
        type: 'password',
        name: 'clientSecret',
        mask: '*',
        message: 'Paste your Client Secret:',
        when: (a) => a.clientId.trim().length > 0
      }
    ]);

    if (!answers.clientId.trim()) {
      console.log(chalk.yellow('  Skipped — connect later with: npm run walkthrough'));
      return;
    }

    this.cm.credentials.youtube = {
      client_id: answers.clientId.trim(),
      client_secret: (answers.clientSecret || '').trim(),
      redirect_uris: ['http://localhost:8080/oauth2callback']
    };
    await this.cm.saveCredentials();

    console.log(chalk.cyan('\nNow let\'s sign in. A Google page will open — approve the access.'));
    console.log(chalk.gray('(You may see "Google hasn\'t verified this app" — click "Continue".'));
    console.log(chalk.gray(' That\'s expected: the "app" is your own Cloud project.)'));

    try {
      const { ModernAuth } = require('./modern-auth');
      const auth = new ModernAuth();
      await auth.authenticate();
      await this.cm.loadTokens();
      console.log(chalk.gray('  Checking which channel this is...'));
      await auth.testAuthentication();
    } catch (error) {
      console.log(chalk.red(`  ✗ Sign-in failed: ${error.message}`));
      console.log(chalk.yellow('  Your Client ID/Secret are saved — retry with: npm run walkthrough'));
    }
  }

  // ── Step 4: channel basics ─────────────────────────────────────────────
  async stepChannelBasics() {
    this.header(4, 'Channel & content basics');

    const existing = this.cm.credentials.channel || {};
    const answers = await inquirer.prompt([
      {
        type: 'input',
        name: 'channelName',
        message: 'What\'s your channel called?',
        default: existing.channelName || 'My Automated Channel'
      },
      {
        type: 'list',
        name: 'postingFrequency',
        message: 'How often should it post?',
        choices: [
          { name: 'Daily', value: 'daily' },
          { name: 'Every other day', value: 'every-2-days' },
          { name: '3 times per week', value: '3-per-week' },
          { name: 'Weekly', value: 'weekly' }
        ],
        default: this.cm.credentials.content?.postingFrequency || 'daily'
      },
      {
        type: 'input',
        name: 'targetAudience',
        message: 'Describe your target audience in one line:',
        default: this.cm.credentials.content?.targetAudience || 'General audience interested in educational content'
      }
    ]);

    this.cm.credentials.channel = {
      ...existing,
      channelName: answers.channelName,
      channelDescription: existing.channelDescription || 'Automated content channel',
      defaultCategory: existing.defaultCategory || '22',
      defaultPrivacy: existing.defaultPrivacy || 'private'
    };
    this.cm.credentials.content = {
      contentTypes: this.cm.credentials.content?.contentTypes || ['tutorial', 'explainer', 'list'],
      competitorChannels: this.cm.credentials.content?.competitorChannels || [],
      targetAudience: answers.targetAudience,
      postingFrequency: answers.postingFrequency,
      preferredPostTime: this.cm.credentials.content?.preferredPostTime || '14:00'
    };
    await this.cm.saveCredentials();

    console.log(chalk.green('  ✓ Saved.') + chalk.gray(' Uploads default to PRIVATE so you can review them first —'));
    console.log(chalk.gray('  set DEFAULT_PRIVACY_STATUS=public in .env when you\'re confident.'));
  }

  // Locally hosted image and voice servers count towards the summary just as
  // cloud keys do. resolveLocal*Config reads credentials.localMedia and the
  // LOCAL_IMAGE_* / LOCAL_TTS_* env vars, so both configuration routes are seen.
  //
  // Only providers generateTTSAudio can actually reach count towards hasTTS.
  // Azure Speech credentials can be stored but have no narration path in
  // utils/ai-video-generator.js, so counting them would promise narration and
  // then emit a silent video from simulateTTSGeneration.
  mediaCapabilities(creds = {}) {
    const hasGemini = Boolean(creds.gemini?.apiKey || process.env.GEMINI_API_KEY);
    const hasOpenAI = Boolean(creds.openai?.apiKey || process.env.OPENAI_API_KEY);

    return {
      hasImages: Boolean(hasOpenAI || hasGemini || resolveLocalImageConfig(creds)),
      hasTTS: Boolean(
        hasOpenAI || hasGemini ||
        creds.elevenLabs?.apiKey || process.env.ELEVENLABS_API_KEY ||
        resolveLocalTTSConfig(creds)
      )
    };
  }

  // ── Step 5: summary ────────────────────────────────────────────────────
  async stepFinish() {
    this.header(5, 'All set — here\'s what your pipeline can do');

    await this.cm.loadCredentials();
    await this.cm.loadTokens();
    const creds = this.cm.credentials;

    const hasText = this.cm.hasAITextProvider();
    const { hasImages, hasTTS } = this.mediaCapabilities(creds);
    const hasMedia = hasImages && hasTTS;
    const hasFFmpeg = await checkFFmpeg();
    const hasUpload = Boolean(creds.youtube && this.cm.tokens.youtube);

    const rows = [
      { ok: hasText, name: 'Write scripts & pick topics', fix: 'step 2 (AI provider)' },
      { ok: hasMedia, name: 'Generate images & voice narration', fix: 'step 2 — a Gemini or OpenAI key, or a local image/voice server' },
      { ok: hasFFmpeg, name: 'Assemble real .mp4 videos', fix: ffmpegInstallHint() },
      { ok: hasUpload, name: 'Upload to YouTube', fix: 'step 3 (YouTube connection)' }
    ];

    for (const row of rows) {
      console.log(row.ok
        ? chalk.green(`  ✓ ${row.name}`)
        : chalk.yellow(`  ✗ ${row.name} — re-run the walkthrough: ${row.fix}`));
    }

    console.log(chalk.cyan.bold('\n🚀 Next steps:'));
    console.log(chalk.white('  1. npm start'));
    console.log(chalk.white('  2. Open http://localhost:3456 and press "Generate Content"'));
    console.log(chalk.white('     (or wait — it generates automatically every day at 6 AM)'));
    console.log(chalk.white('  3. Finished videos land in data/videos/ and upload as PRIVATE'));
    console.log(chalk.gray('\nChanged your mind about anything? Just run: npm run walkthrough'));
  }
}

if (require.main === module) {
  new SetupWalkthrough().run().catch(error => {
    console.error(chalk.red('\nWalkthrough failed:'), error.message);
    console.log(chalk.yellow('Your progress so far is saved — re-run: npm run walkthrough'));
    process.exit(1);
  });
}

module.exports = { SetupWalkthrough, AI_PROVIDER_GUIDE };
