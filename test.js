const { Database } = require('./database/db');
const { Logger } = require('./utils/logger');
const { CredentialManager } = require('./utils/credential-manager');
const chalk = require('chalk');
const path = require('path');
const { ProductionReadinessService } = require('./utils/production-readiness-service');
const { normalizeTags, validateYouTubeMetadata } = require('./utils/youtube-metadata-validator');

class SystemTest {
  constructor() {
    this.logger = new Logger('SystemTest');
    this.testResults = {};
  }

  async runAllTests() {
    console.log(chalk.cyan.bold('\n🧪 YouTube Automation Agent - System Test'));
    console.log(chalk.gray('═'.repeat(60)));
    
    const tests = [
      { name: 'Database Connection', test: () => this.testDatabase() },
      { name: 'Production Persistence', test: () => this.testProductionPersistence() },
      { name: 'Automation Events Table', test: () => this.testAutomationEventsTable() },
      { name: 'Local Activation Metrics', test: () => this.testActivationMetrics() },
      { name: 'Anonymous Telemetry Opt-in', test: () => this.testAnonymousTelemetryOptIn() },
      { name: 'Operator Workflow API', test: () => this.testOperatorWorkflowAPI() },
      { name: 'Autonomous Channel Operator', test: () => this.testAutonomousChannelOperator() },
      { name: 'Closed-loop Channel Learning', test: () => this.testChannelLearningLoop() },
      { name: 'Production Readiness Gate', test: () => this.testProductionReadinessGate() },
      { name: 'API Validation and Security', test: () => this.testAPIValidationAndSecurity() },
      { name: 'Publishing Safety', test: () => this.testPublishingSafety() },
      { name: 'Multi-Provider Credential Validation', test: () => this.testCredentialValidation() },
      { name: 'AI Text Service Token Compatibility', test: () => this.testAITextServiceTokenParams() },
      { name: 'Placeholder Scheduling Guard', test: () => this.testPlaceholderSchedulingGuard() },
      { name: 'FFmpeg Resolution', test: () => this.testFFmpegResolution() },
      { name: 'Gemini Media Provider Selection', test: () => this.testGeminiMediaProvider() },
      { name: 'Local Provider Registry', test: () => this.testLocalProviderRegistry() },
      { name: 'Local Text Provider', test: () => this.testLocalTextProvider() },
      { name: 'Local Image Backends', test: () => this.testLocalImageBackends() },
      { name: 'ComfyUI Backend', test: () => this.testComfyUIBackend() },
      { name: 'Local Narration', test: () => this.testLocalNarration() },
      { name: 'Local Media Setup Surfaces', test: () => this.testLocalMediaSetupSurfaces() },
      { name: 'Slideshow Renderer', test: () => this.testSlideshowRenderer() },
      { name: 'Evergreen Template Topics', test: () => this.testEvergreenTopics() },
      { name: 'Walkthrough Module', test: () => this.testWalkthroughModule() },
      { name: 'Logger System', test: () => this.testLogger() },
      { name: 'Directory Structure', test: () => this.testDirectories() },
      { name: 'Agent Loading', test: () => this.testAgentLoading() },
      { name: 'Configuration Files', test: () => this.testConfiguration() }
    ];

    let passed = 0;
    let failed = 0;

    for (const { name, test } of tests) {
      try {
        console.log(chalk.cyan(`\n🔍 Testing ${name}...`));
        await test();
        console.log(chalk.green(`✅ ${name} - PASSED`));
        this.testResults[name] = { status: 'PASSED' };
        passed++;
      } catch (error) {
        console.log(chalk.red(`❌ ${name} - FAILED`));
        console.log(chalk.red(`   Error: ${error.message}`));
        this.testResults[name] = { status: 'FAILED', error: error.message };
        failed++;
      }
    }

    // Display summary
    console.log(chalk.gray('\n' + '═'.repeat(60)));
    console.log(chalk.cyan.bold('📊 Test Summary:'));
    console.log(chalk.green(`✅ Passed: ${passed}`));
    console.log(chalk.red(`❌ Failed: ${failed}`));
    console.log(chalk.cyan(`📝 Total: ${passed + failed}`));

    if (failed === 0) {
      console.log(chalk.green.bold('\n🎉 All tests passed! System is ready to run.'));
      console.log(chalk.cyan('Run: npm start'));
    } else {
      console.log(chalk.yellow.bold('\n⚠️  Some tests failed. Please check the errors above.'));
      console.log(chalk.cyan('Run: npm run setup (to reconfigure)'));
    }

    return failed === 0;
  }

  async testDatabase() {
    const db = new Database();
    await db.initialize();
    
    // Test basic operations
    const stats = await db.getStats();
    if (!stats) throw new Error('Failed to get database stats');
    
    // Test settings
    await db.setSetting('test_key', 'test_value', 'Test setting');
    const value = await db.getSetting('test_key');
    if (value !== 'test_value') throw new Error('Settings read/write failed');
    
    await db.close();
    this.logger.info('Database test completed successfully');
  }

  async testProductionPersistence() {
    const db = new Database();
    await db.initialize();

    const production = {
      id: `prod_test_${Date.now()}`,
      status: 'processing',
      assets: { finalVideo: { path: 'placeholder.mp4' } },
      timeline: { created: new Date().toISOString() },
      scheduledPublishTime: new Date().toISOString(),
      priority: 25,
      estimatedDuration: '1:00'
    };

    const firstId = await db.saveProductionData(production);
    if (firstId !== production.id) {
      throw new Error('saveProductionData did not return the production id');
    }

    const secondId = await db.saveProductionData({
      ...production,
      status: 'ready',
      priority: 90
    });
    if (secondId !== production.id) {
      throw new Error('saveProductionData upsert did not return the production id');
    }

    const saved = await db.getRow('SELECT status, priority FROM productions WHERE id = ?', [production.id]);
    if (!saved || saved.status !== 'ready' || saved.priority !== 90) {
      throw new Error('saveProductionData did not upsert the existing production row');
    }

    await db.executeQuery('DELETE FROM productions WHERE id = ?', [production.id]);
    await db.close();
    this.logger.info('Production persistence test completed successfully');
  }

  async testAutomationEventsTable() {
    const db = new Database();
    await db.initialize();

    await db.executeQuery(
      'INSERT INTO automation_events (event_type, status, data, created_at) VALUES (?, ?, ?, datetime("now"))',
      ['test_event', 'success', JSON.stringify({ ok: true })]
    );

    const row = await db.getRow(
      'SELECT event_type, status, data FROM automation_events WHERE event_type = ? ORDER BY created_at DESC',
      ['test_event']
    );

    if (!row || row.status !== 'success') {
      throw new Error('automation_events row was not persisted');
    }

    await db.executeQuery('DELETE FROM automation_events WHERE event_type = ?', ['test_event']);
    await db.close();
    this.logger.info('Automation events table test completed successfully');
  }

  async testActivationMetrics() {
    const fs = require('fs').promises;
    const { ActivationMetrics } = require('./utils/activation-metrics');
    const db = new Database();
    await db.initialize();
    const id = `activation_test_${Date.now()}`;
    const videoPath = path.join(__dirname, 'temp', `${id}.mp4`);
    const mp4Header = Buffer.from([
      0x00, 0x00, 0x00, 0x18,
      0x66, 0x74, 0x79, 0x70,
      0x69, 0x73, 0x6f, 0x6d
    ]);

    try {
      await fs.mkdir(path.dirname(videoPath), { recursive: true });
      await fs.writeFile(videoPath, mp4Header);
      await db.saveProductionData({
        id,
        status: 'ready',
        assets: { finalVideo: { path: videoPath, simulated: false } },
        timeline: { readyForUpload: new Date().toISOString() },
        scheduledPublishTime: null,
        priority: 1,
        estimatedDuration: '0:01'
      });

      const activation = new ActivationMetrics(db);
      const summary = await activation.getSummary();
      if (!summary.milestones.firstRealVideo.achieved || summary.counts.realVideos < 1) {
        throw new Error('A verified non-simulated MP4 was not counted as activation');
      }

      await fs.writeFile(videoPath, Buffer.from('renamed-but-not-an-mp4'));
      const invalidContainerSummary = await activation.getSummary();
      if (invalidContainerSummary.counts.realVideos >= summary.counts.realVideos) {
        throw new Error('A file with an .mp4 extension but no MP4 signature was counted as activation');
      }

      await fs.writeFile(videoPath, mp4Header);
      await db.updateProductionData({
        id,
        status: 'simulated',
        assets: { finalVideo: { path: videoPath, simulated: true } },
        timeline: {},
        scheduledPublishTime: null,
        priority: 1
      });
      const simulatedSummary = await activation.getSummary();
      if (simulatedSummary.counts.realVideos >= summary.counts.realVideos) {
        throw new Error('A simulated MP4 was incorrectly counted as activation');
      }
    } finally {
      await db.executeQuery('DELETE FROM productions WHERE id = ?', [id]);
      await fs.unlink(videoPath).catch(() => {});
      await db.close();
    }

    this.logger.info('Local activation metrics test completed successfully');
  }

  async testAnonymousTelemetryOptIn() {
    const { AnonymousTelemetry } = require('./utils/anonymous-telemetry');
    const savedEnabled = process.env.ANONYMOUS_TELEMETRY_ENABLED;
    const savedEndpoint = process.env.ANONYMOUS_TELEMETRY_ENDPOINT;
    const db = new Database();
    await db.initialize();
    try {
      delete process.env.ANONYMOUS_TELEMETRY_ENABLED;
      delete process.env.ANONYMOUS_TELEMETRY_ENDPOINT;
      const telemetry = new AnonymousTelemetry(db, this.logger);
      if (telemetry.configuration().enabled) throw new Error('Anonymous telemetry was enabled without opt-in');

      process.env.ANONYMOUS_TELEMETRY_ENABLED = 'true';
      process.env.ANONYMOUS_TELEMETRY_ENDPOINT = 'http://example.com/events';
      if (telemetry.configuration().enabled) throw new Error('Anonymous telemetry accepted a non-HTTPS endpoint');
    } finally {
      if (savedEnabled === undefined) delete process.env.ANONYMOUS_TELEMETRY_ENABLED;
      else process.env.ANONYMOUS_TELEMETRY_ENABLED = savedEnabled;
      if (savedEndpoint === undefined) delete process.env.ANONYMOUS_TELEMETRY_ENDPOINT;
      else process.env.ANONYMOUS_TELEMETRY_ENDPOINT = savedEndpoint;
      await db.close();
    }
    this.logger.info('Anonymous telemetry opt-in test completed successfully');
  }

  async testOperatorWorkflowAPI() {
    const { YouTubeAutomationAgent } = require('./index');
    const { OperatorService } = require('./utils/operator-service');
    const db = new Database();
    await db.initialize();
    let server;
    let job;
    let learningRecommendation;

    try {
      job = await db.createGenerationJob({ topic: 'Operator workflow test', style: 'explainer', length: 'short' });
      await db.updateGenerationJob(job.id, { status: 'running', stage: 'script', progress: 25 });
      const updated = await db.getGenerationJob(job.id);
      if (updated.stage !== 'script' || updated.progress !== 25) {
        throw new Error('Generation job progress was not persisted');
      }

      const operator = new OperatorService(db);
      operator.notify = async () => null;
      const quality = await operator.runQualityChecks({
        script: { title: 'Test title', fullScript: 'x'.repeat(250) },
        seo: { title: 'Test title', description: 'x'.repeat(80), tags: ['one', 'two', 'three'] },
        assets: { finalVideo: { path: 'placeholder.info', simulated: true } }
      }, { bannedTopics: [] });
      if (quality.passed || !quality.blockingFailures.includes('video')) {
        throw new Error('Quality gate did not block a simulated video');
      }

      const agent = new YouTubeAutomationAgent();
      agent.db = db;
      agent.operator = operator;
      agent.agents = {
        analytics: {
          getRecentAnalytics: async () => ({ totalVideos: 0, averagePerformanceScore: 0, topPerformers: [], insights: [] })
        }
      };
      agent.scheduler = {
        isEnabled: true,
        pauseAutomation: async function() { this.isEnabled = false; },
        resumeAutomation: async function() { this.isEnabled = true; }
      };
      agent.isInitialized = true;
      agent.setupAPI();
      server = await new Promise(resolve => {
        const running = agent.app.listen(0, () => resolve(running));
      });
      const { port } = server.address();
      const response = await fetch(`http://127.0.0.1:${port}/api/dashboard`);
      const dashboard = await response.json();
      if (
        !response.ok ||
        !Array.isArray(dashboard.jobs) ||
        !Array.isArray(dashboard.pipeline) ||
        !Array.isArray(dashboard.operatorRuns) ||
        dashboard.activation?.privacy !== 'local-only'
      ) {
        throw new Error('Operator dashboard API did not return its data contract');
      }
      const unavailableStart = await fetch(`http://127.0.0.1:${port}/api/operator/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      if (unavailableStart.status !== 503) {
        throw new Error('Autonomous operator did not fail closed when its strategy agent was unavailable');
      }

      learningRecommendation = await db.saveLearningRecommendation({
        fingerprint: `operator-api-${Date.now()}`,
        category: 'format',
        title: 'Test evidence-backed recommendation',
        rationale: 'Created only for API contract verification.',
        evidence: { sampleSize: 4 },
        proposedChange: { target: 'future_plans', prefer: 'tutorial' },
        confidence: 'medium'
      });
      const approveLearning = await fetch(
        `http://127.0.0.1:${port}/api/learning/recommendations/${learningRecommendation.id}/approve`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }
      );
      const approvedLearning = await approveLearning.json();
      if (!approveLearning.ok || approvedLearning.result?.status !== 'approved') {
        throw new Error('Learning recommendation review API did not persist approval');
      }
    } finally {
      if (server) await new Promise(resolve => server.close(resolve));
      if (job) await db.executeQuery('DELETE FROM generation_jobs WHERE id = ?', [job.id]);
      if (learningRecommendation) await db.executeQuery('DELETE FROM learning_recommendations WHERE id = ?', [learningRecommendation.id]);
      await db.close();
    }

    this.logger.info('Operator workflow API test completed successfully');
  }

  async testAutonomousChannelOperator() {
    const { ContentStrategyAgent } = require('./agents/content-strategy-agent');
    const { AutonomousChannelOperator } = require('./utils/autonomous-channel-operator');
    const db = new Database();
    await db.initialize();
    const previousStrategy = await db.getChannelStrategy();
    let run;

    try {
      const strategy = await db.saveChannelStrategy({
        objective: 'Teach small teams to automate useful work',
        audience: 'Small business operators',
        valueProposition: 'Practical steps without hype',
        contentPillars: ['AI workflows', 'Automation playbooks'],
        cadencePerWeek: 2,
        videosPerRun: 2,
        defaultFormat: 'tutorial',
        defaultLength: 'short',
        successMetric: 'Returning viewers',
        constraints: 'Do not invent statistics',
        status: 'active'
      });
      if (strategy.contentPillars.length !== 2 || strategy.cadence_per_week !== 2) {
        throw new Error('Channel strategy was not persisted correctly');
      }

      const strategyAgent = new ContentStrategyAgent(db, {});
      strategyAgent.analyzeTrends = async function() {
        this.trendingTopics = [{ topic: 'practical AI workflows', score: 8, sources: ['trending'] }];
        this.competitorData = [];
      };
      const planned = await strategyAgent.researchAndPlanChannel(strategy);
      if (planned.plan.length !== 2 || !planned.research.sources.includes('YouTube most-popular videos')) {
        throw new Error('Strategy did not produce an evidence-labeled autonomous plan');
      }

      const receivedInputs = [];
      const operator = new AutonomousChannelOperator(db, {
        researchAndPlan: async () => planned,
        startGenerationJob: async input => {
          receivedInputs.push(input);
          return { id: `fake-job-${receivedInputs.length}` };
        },
        waitForGenerationJob: async jobId => ({
          id: jobId,
          status: 'completed',
          production_id: `production-${jobId}`,
          details: { reviewStatus: 'needs_review' }
        })
      });
      run = await operator.start(strategy);
      await operator.activeRuns.get(run.id);
      const completed = await db.getOperatorRun(run.id);
      if (
        completed.status !== 'waiting_review' ||
        completed.generatedJobs.length !== 2 ||
        receivedInputs.some(input => input.source !== 'autonomous_operator' || !input.strategyContext?.angle)
      ) {
        throw new Error('Autonomous operator did not execute the planned workflow');
      }
    } finally {
      if (run) {
        const stored = await db.getOperatorRun(run.id);
        for (const item of stored?.generatedJobs || []) {
          if (item.ideaId) await db.executeQuery('DELETE FROM content_ideas WHERE id = ?', [item.ideaId]);
        }
        await db.executeQuery('DELETE FROM operator_runs WHERE id = ?', [run.id]);
      }
      if (previousStrategy) {
        await db.saveChannelStrategy({
          objective: previousStrategy.objective,
          audience: previousStrategy.audience,
          valueProposition: previousStrategy.value_proposition,
          contentPillars: previousStrategy.contentPillars,
          cadencePerWeek: previousStrategy.cadence_per_week,
          videosPerRun: previousStrategy.videos_per_run,
          defaultFormat: previousStrategy.default_format,
          defaultLength: previousStrategy.default_length,
          successMetric: previousStrategy.success_metric,
          constraints: previousStrategy.constraints,
          status: previousStrategy.status
        });
      } else {
        await db.executeQuery("DELETE FROM channel_strategies WHERE id = 'default'");
      }
      await db.close();
    }

    this.logger.info('Autonomous channel operator test completed successfully');
  }

  async testChannelLearningLoop() {
    const fs = require('fs').promises;
    const os = require('os');
    const { ChannelLearningEngine } = require('./utils/channel-learning-engine');
    const { ContentStrategyAgent } = require('./agents/content-strategy-agent');
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yaa-learning-'));
    const db = new Database();
    db.dbPath = path.join(directory, 'learning.db');
    await db.initialize();

    try {
      const learning = new ChannelLearningEngine(db);
      const report = (videoId, format, performanceScore, ctr, retention, simulated = false) => ({
        videoId,
        videoDetails: {
          title: `${format} automation guide`,
          publishedAt: new Date(Date.now() - 8 * 86400000).toISOString()
        },
        analytics: {
          simulated,
          views: { totalViews: 500, totalImpressions: 5000, averageCTR: ctr },
          watchTime: { averageViewPercentage: retention, averageViewDuration: 240, totalWatchTime: 2000 },
          engagement: { engagementRate: format === 'tutorial' ? 6 : 2 }
        },
        thumbnailMetrics: { impressions: 5000, clickThroughRate: ctr },
        performance: { score: performanceScore, grade: 'B' }
      });
      const context = format => ({
        strategy: { topic: `${format} topic`, contentType: format, requestedLengthKey: 'medium' },
        script: { hook: 'A concise opening that immediately promises a useful and concrete result.' },
        thumbnail: { concept: { composition: 'centered' } }
      });

      await learning.capture(report('learning-tutorial-1', 'tutorial', 88, 7.5, 62), context('tutorial'), '7d');
      await learning.capture(report('learning-tutorial-2', 'tutorial', 84, 7, 58), context('tutorial'), '7d');
      await learning.capture(report('learning-list-1', 'list', 52, 3.5, 39), context('list'), '7d');
      await learning.capture(report('learning-list-2', 'list', 48, 3, 35), context('list'), '7d');
      await learning.capture(report('learning-simulated', 'review', 99, 12, 90, true), context('review'), '7d');

      const summary = await learning.getSummary();
      const recommendation = summary.recommendations.find(item => item.category === 'format');
      if (summary.measuredVideos !== 4 || !recommendation || !/tutorial/.test(recommendation.title)) {
        throw new Error('Learning engine did not derive a real-evidence format recommendation');
      }
      if (summary.recommendations.some(item => /review/.test(item.title))) {
        throw new Error('Simulated analytics influenced a learning recommendation');
      }

      const approved = await db.reviewLearningRecommendation(recommendation.id, 'approved');
      if (approved.status !== 'approved') throw new Error('Learning recommendation approval was not persisted');

      const strategyAgent = new ContentStrategyAgent(db, {});
      strategyAgent.analyzeTrends = async function() {
        this.trendingTopics = [];
        this.competitorData = [];
      };
      const planned = await strategyAgent.researchAndPlanChannel({
        objective: 'Teach useful automation',
        audience: 'Small teams',
        value_proposition: 'Practical guidance',
        contentPillars: ['Automation'],
        videos_per_run: 1,
        default_format: 'tutorial',
        default_length: 'medium'
      });
      if (
        planned.research.approvedLearnings.length !== 1 ||
        !planned.research.sources.includes('Operator-approved channel performance learnings')
      ) {
        throw new Error('Approved learning was not supplied to autonomous planning');
      }

      const due = await learning.getDueMeasurementWindows({
        youtube_id: 'unmeasured-video',
        published_at: new Date(Date.now() - 8 * 86400000).toISOString()
      });
      if (!due.includes('24h') || !due.includes('7d')) {
        throw new Error('24-hour and 7-day learning windows were not scheduled');
      }

      const { YouTubeAutomationAgent } = require('./index');
      const { ThumbnailDesignerAgent } = require('./agents/thumbnail-designer-agent');
      const workflow = new YouTubeAutomationAgent();
      const titleVariants = workflow.buildTitleExperimentVariants('Automate Your Weekly Reporting');
      const selected = workflow.validateEditorData(
        { selectedTitleVariant: 1, selectedThumbnailVariant: 2 },
        { packagingExperiment: { titleVariants, thumbnailVariants: [{}, {}, {}] } }
      );
      if (titleVariants.length !== 3 || selected.selectedTitleVariant !== 1 || selected.selectedThumbnailVariant !== 2) {
        throw new Error('Packaging experiment selections were not validated');
      }

      const thumbnailDesigner = new ThumbnailDesignerAgent(db, {});
      thumbnailDesigner.createThumbnail = async (_concept, suffix) => `base-${suffix}`;
      thumbnailDesigner.addTextOverlay = async (_path, _concept, suffix) => `overlay-${suffix}`;
      thumbnailDesigner.optimizeForYouTube = async (_path, suffix) => `optimized-${suffix}.jpg`;
      const thumbnailVariants = await thumbnailDesigner.generateABVariants({
        primaryText: 'GUIDE',
        colors: { primary: 'blue', secondary: 'white', accent: 'green' },
        composition: 'split'
      });
      if (thumbnailVariants.length !== 3 || thumbnailVariants.some(item => !item.path.endsWith('.jpg'))) {
        throw new Error('Approved packaging learning did not produce complete thumbnail variants');
      }
    } finally {
      await db.close();
      await fs.rm(directory, { recursive: true, force: true });
    }

    this.logger.info('Closed-loop channel learning test completed successfully');
  }

  async testProductionReadinessGate() {
    const fs = require('fs').promises;
    const os = require('os');
    let savedRun = null;
    const db = {
      generateId: () => 'readiness_test',
      saveReadinessRun: async run => {
        savedRun = {
          ...run,
          started_at: run.startedAt,
          completed_at: run.completedAt
        };
        return savedRun;
      },
      getLatestReadinessRun: async () => savedRun
    };
    const passingProbe = label => async () => ({ message: `${label} verified` });
    const service = new ProductionReadinessService(db, { credentials: {} }, {
      probes: {
        text: passingProbe('Text'),
        image: passingProbe('Image'),
        narration: passingProbe('Narration'),
        videoAssembly: passingProbe('Video'),
        youtube: passingProbe('YouTube'),
        metadata: passingProbe('Metadata')
      }
    });
    const passed = await service.run({ includePaidMedia: true });
    if (passed.status !== 'passed' || passed.checks.length !== 6 || !savedRun) {
      throw new Error('A successful readiness run was not persisted correctly');
    }
    await service.assertReady('Test automation');

    const failingService = new ProductionReadinessService(db, { credentials: {} }, {
      probes: {
        text: passingProbe('Text'),
        image: passingProbe('Image'),
        narration: passingProbe('Narration'),
        videoAssembly: passingProbe('Video'),
        youtube: async () => { throw new Error('token rejected sk-secret-value'); },
        metadata: passingProbe('Metadata')
      }
    });
    const failed = await failingService.run();
    if (failed.status !== 'failed' || failed.blockingFailures[0] !== 'youtube_access') {
      throw new Error('A blocking readiness probe did not fail closed');
    }
    if (failed.checks.find(check => check.id === 'youtube_access').message.includes('sk-secret-value')) {
      throw new Error('Readiness diagnostics did not redact a provider-shaped secret');
    }
    let blocked = false;
    try {
      await failingService.assertReady('Test publishing');
    } catch (error) {
      blocked = error.status === 409;
    }
    if (!blocked) throw new Error('Failed readiness did not block protected automation');

    const tags = normalizeTags(['#Automation', 'automation', 'bad"tag', 'x'.repeat(140)]);
    const metadata = validateYouTubeMetadata({
      title: 'A valid title',
      description: 'A valid upload description.',
      tags,
      metadata: { category: 22, language: 'en' }
    });
    if (!metadata.valid || tags[0] !== 'Automation' || tags.includes('automation') || tags.some(tag => tag.includes('"') || tag.length > 100)) {
      throw new Error('YouTube metadata normalization is unsafe or invalid');
    }

    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yaa-readiness-db-'));
    const persistenceDb = new Database();
    persistenceDb.dbPath = path.join(directory, 'readiness.db');
    try {
      await persistenceDb.initialize();
      await persistenceDb.saveReadinessRun(passed);
      const persisted = await persistenceDb.getLatestReadinessRun();
      if (persisted?.id !== passed.id || persisted.checks.length !== 6 || persisted.summary.passed !== 6) {
        throw new Error('Readiness evidence did not round-trip through SQLite');
      }
    } finally {
      await persistenceDb.close();
      await fs.rm(directory, { recursive: true, force: true });
    }
    this.logger.info('Production readiness gate test completed successfully');
  }

  async testAPIValidationAndSecurity() {
    const { YouTubeAutomationAgent } = require('./index');
    const agent = new YouTubeAutomationAgent();

    if (typeof agent.validateGenerateRequestBody !== 'function') {
      throw new Error('validateGenerateRequestBody is not implemented');
    }
    if (typeof agent.requireAPIKey !== 'function') {
      throw new Error('requireAPIKey is not implemented');
    }

    const valid = agent.validateGenerateRequestBody({
      topic: 'Node automation',
      style: 'tutorial'
    });
    if (!valid.valid || valid.value.topic !== 'Node automation') {
      throw new Error('Valid generate request was rejected');
    }

    const invalidTopic = agent.validateGenerateRequestBody({ topic: 123 });
    if (invalidTopic.valid || invalidTopic.status !== 400) {
      throw new Error('Non-string topic was not rejected');
    }

    // The dashboard's "Generate Content Now" button sends an explicit null topic
    // to mean "pick a trending topic for me". null must be accepted, not rejected.
    const dashboardPayload = agent.validateGenerateRequestBody({ topic: null, style: 'story' });
    if (!dashboardPayload.valid) {
      throw new Error(`Dashboard generate payload was rejected: ${dashboardPayload.error}`);
    }
    if (dashboardPayload.value.topic !== null || dashboardPayload.value.style !== 'story') {
      throw new Error('Null topic was not normalised to an auto-selected topic');
    }

    const nullStyle = agent.validateGenerateRequestBody({ topic: 'Node automation', style: null });
    if (!nullStyle.valid || nullStyle.value.style !== null) {
      throw new Error('Null style was not accepted as "no style preference"');
    }

    const nullLength = agent.validateGenerateRequestBody({ topic: null, style: null, length: null });
    if (!nullLength.valid || nullLength.value.length !== 'medium') {
      throw new Error('Null length did not fall back to the default length');
    }

    const blankTopic = agent.validateGenerateRequestBody({ topic: '   ' });
    if (!blankTopic.valid || blankTopic.value.topic !== null) {
      throw new Error('Whitespace-only topic was not normalised to null');
    }

    const invalidStyle = agent.validateGenerateRequestBody({ style: 'x'.repeat(51) });
    if (invalidStyle.valid || invalidStyle.status !== 400) {
      throw new Error('Overlong style was not rejected');
    }

    const previousKey = process.env.API_KEY;
    process.env.API_KEY = 'test-secret';
    const middleware = agent.requireAPIKey();

    let rejectedNextCalled = false;
    const rejectedResponse = this.createMockResponse();
    middleware({ get: () => 'wrong-secret' }, rejectedResponse, () => {
      rejectedNextCalled = true;
    });

    if (rejectedNextCalled || rejectedResponse.statusCode !== 401) {
      throw new Error('Invalid API key was not rejected');
    }

    let acceptedNextCalled = false;
    const acceptedResponse = this.createMockResponse();
    middleware({ get: () => 'test-secret' }, acceptedResponse, () => {
      acceptedNextCalled = true;
    });

    if (!acceptedNextCalled || acceptedResponse.statusCode) {
      throw new Error('Valid API key was not accepted');
    }

    if (previousKey === undefined) {
      delete process.env.API_KEY;
    } else {
      process.env.API_KEY = previousKey;
    }

    this.logger.info('API validation and security test completed successfully');
  }

  createMockResponse() {
    return {
      statusCode: null,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      }
    };
  }

  async testPublishingSafety() {
    const { PublishingSchedulingAgent } = require('./agents/publishing-scheduling-agent');
    const agent = new PublishingSchedulingAgent({
      updateScheduleEntry: async () => {}
    }, {});

    agent.publishQueue = [
      { productionId: 'prod-a', title: 'A', status: 'scheduled', metadata: {} },
      { productionId: 'prod-b', title: 'B', status: 'scheduled', metadata: {} }
    ];
    agent.uploadToYouTube = async () => ({ id: 'youtube-1' });

    await agent.publishContent('prod-a');

    if (agent.publishQueue.length !== 1 || agent.publishQueue[0].productionId !== 'prod-b') {
      throw new Error('publishContent removed the wrong publish queue entries');
    }

    let missingFileRejected = false;
    try {
      await agent.getVideoStream(path.join(__dirname, 'data', 'missing-placeholder.mp4'));
    } catch (error) {
      missingFileRejected = /video file not found/.test(error.message);
    }

    if (!missingFileRejected) {
      throw new Error('getVideoStream did not reject a missing video file');
    }

    this.logger.info('Publishing safety test completed successfully');
  }

  async testCredentialValidation() {
    const { PROVIDERS } = require('./utils/ai-text-service');
    const manager = new CredentialManager();

    // Isolate the test from any API keys set in the environment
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
      manager.credentials = { youtube: { client_id: 'x' }, gemini: { apiKey: 'gm-test' } };
      if (manager.getMissingCredentials().length !== 0) {
        throw new Error('Gemini-only configuration was incorrectly reported as missing credentials');
      }

      manager.credentials = { youtube: { client_id: 'x' }, aiProvider: { provider: 'openrouter', apiKey: 'sk-or-test' } };
      if (manager.getMissingCredentials().length !== 0) {
        throw new Error('OpenRouter configuration was incorrectly reported as missing credentials');
      }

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

      manager.credentials = { youtube: { client_id: 'x' } };
      const missingProvider = manager.getMissingCredentials();
      if (missingProvider.length !== 1 || !/AI provider/.test(missingProvider[0])) {
        throw new Error('Missing AI provider was not detected');
      }

      manager.credentials = { openai: { apiKey: 'sk-test' } };
      const missingYouTube = manager.getMissingCredentials();
      if (missingYouTube.length !== 1 || missingYouTube[0] !== 'youtube') {
        throw new Error('Missing YouTube credentials were not detected');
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

    this.logger.info('Credential validation test completed successfully');
  }

  async testAITextServiceTokenParams() {
    const { AITextService } = require('./utils/ai-text-service');

    const savedEnv = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const service = new AITextService({
        aiProvider: { provider: 'openai', apiKey: 'test-key', model: 'gpt-5.6' }
      });

      // Newer OpenAI models (gpt-5.x) reject max_tokens — the request must use
      // max_completion_tokens, never the legacy spelling.
      const calls = [];
      service.client.chat.completions.create = async (params) => {
        calls.push(params);
        return { choices: [{ message: { content: '{"ok":true}' } }] };
      };

      const result = await service.generateText('test prompt', { maxTokens: 512 });
      if (result !== '{"ok":true}') throw new Error('generateText did not return the model content');
      if (calls[0].max_completion_tokens !== 512) {
        throw new Error('Modern models must receive max_completion_tokens, not max_tokens');
      }
      if (calls[0].max_tokens !== undefined) {
        throw new Error('Legacy max_tokens must not be sent to modern models');
      }

      // Legacy models reject max_completion_tokens with a 400 — the service must
      // retry the identical request using max_tokens.
      let attempt = 0;
      service.client.chat.completions.create = async (_params) => {
        attempt++;
        if (attempt === 1) {
          const err = new Error("Unsupported parameter: 'max_completion_tokens' is not supported with this model.");
          err.status = 400;
          throw err;
        }
        return { choices: [{ message: { content: 'legacy-ok' } }] };
      };
      const legacyResult = await service.generateText('legacy prompt');
      if (legacyResult !== 'legacy-ok') throw new Error('Legacy fallback did not return content');
      if (attempt !== 2) throw new Error('Expected exactly one retry with max_tokens');

      // An empty model body must surface as a descriptive error, not the cryptic
      // "Unexpected end of JSON input" the agents used to log.
      service.client.chat.completions.create = async () => ({ choices: [{ message: { content: '' } }] });
      let emptyRejected = false;
      try {
        await service.generateText('empty prompt');
      } catch (error) {
        emptyRejected = /empty response/i.test(error.message);
      }
      if (!emptyRejected) {
        throw new Error('Empty response was not rejected with a descriptive error');
      }

      // Gemini 3.5+ rejects/deprecates sampling parameters. Keep the latest
      // Gemini default on the parameter-safe request path.
      const geminiCalls = [];
      const geminiService = Object.create(AITextService.prototype);
      geminiService.gemini = {
        models: {
          generateContent: async (params) => {
            geminiCalls.push(params);
            return { text: 'gemini-ok' };
          }
        }
      };
      geminiService.client = null;
      geminiService.model = 'gemini-3.7-flash';
      geminiService.providerName = 'Google Gemini';

      const geminiResult = await geminiService.generateText('gemini prompt', { temperature: 0.2 });
      if (geminiResult !== 'gemini-ok') throw new Error('Gemini generation did not return content');
      if (geminiCalls[0].config.temperature !== undefined) {
        throw new Error('Gemini 3.7 must not receive the deprecated temperature parameter');
      }
    } finally {
      if (savedEnv === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = savedEnv;
    }

    this.logger.info('AI text service token parameter test completed successfully');
  }

  async testPlaceholderSchedulingGuard() {
    const { PublishingSchedulingAgent } = require('./agents/publishing-scheduling-agent');
    const agent = new PublishingSchedulingAgent({
      saveScheduleEntry: async () => {}
    }, {});

    const simulated = await agent.scheduleContent({
      id: 'prod-simulated',
      script: { title: 'Simulated' },
      assets: { finalVideo: { path: 'video.mp4.assembly.json', simulated: true } }
    });
    if (simulated !== null) {
      throw new Error('Simulated production was scheduled for publishing');
    }

    const missingVideo = await agent.scheduleContent({
      id: 'prod-missing',
      script: { title: 'Missing' },
      assets: {}
    });
    if (missingVideo !== null) {
      throw new Error('Production without a final video was scheduled for publishing');
    }

    const real = await agent.scheduleContent({
      id: 'prod-real',
      script: { title: 'Real' },
      priority: 50,
      scheduledPublishTime: new Date().toISOString(),
      assets: { finalVideo: { path: 'video.mp4' }, thumbnail: {}, captions: {} },
      seo: {}
    });
    if (!real || agent.publishQueue.length !== 1) {
      throw new Error('Real production was not scheduled for publishing');
    }

    this.logger.info('Placeholder scheduling guard test completed successfully');
  }

  async testFFmpegResolution() {
    const { getFFmpegPath, checkFFmpeg, ffmpegInstallHint } = require('./utils/ffmpeg');

    const ffmpegPath = getFFmpegPath();
    if (typeof ffmpegPath !== 'string' || ffmpegPath.length === 0) {
      throw new Error('getFFmpegPath did not return a usable path');
    }

    const available = await checkFFmpeg();
    if (typeof available !== 'boolean') {
      throw new Error('checkFFmpeg did not return a boolean');
    }

    if (!/FFmpeg/i.test(ffmpegInstallHint())) {
      throw new Error('ffmpegInstallHint did not return install guidance');
    }

    this.logger.info(`FFmpeg resolution test completed (binary: ${ffmpegPath}, available: ${available})`);
  }

  async testGeminiMediaProvider() {
    const { AIVideoGenerator } = require('./utils/ai-video-generator');

    const envKeys = [
      'OPENAI_API_KEY', 'GEMINI_API_KEY', 'REPLICATE_API_KEY', 'ELEVENLABS_API_KEY',
      'LOCAL_IMAGE_BACKEND', 'LOCAL_IMAGE_BASE_URL', 'LOCAL_TTS_BASE_URL'
    ];
    const savedEnv = {};
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    try {
      const geminiOnly = new AIVideoGenerator({ gemini: { apiKey: 'test-key' } });
      if (!geminiOnly.gemini) {
        throw new Error('Gemini media service was not initialized from gemini credentials');
      }
      if (geminiOnly.openai) {
        throw new Error('OpenAI client initialized without a key');
      }

      const none = new AIVideoGenerator({});
      if (none.gemini || none.openai) {
        throw new Error('Media services initialized without any credentials');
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

    this.logger.info('Gemini media provider selection test completed successfully');
  }

  async testSlideshowRenderer() {
    const { AIVideoGenerator } = require('./utils/ai-video-generator');
    const { checkFFmpeg } = require('./utils/ffmpeg');
    const fs = require('fs').promises;
    const os = require('os');

    if (!(await checkFFmpeg())) {
      this.logger.warn('FFmpeg unavailable — skipping slideshow renderer test');
      return;
    }

    const sharp = require('sharp');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yaa-slides-'));

    try {
      const stills = [];
      for (let i = 0; i < 3; i++) {
        const stillPath = path.join(dir, `slide_${i}.png`);
        await sharp({
          create: { width: 320, height: 180, channels: 3, background: { r: 60 * i, g: 80, b: 160 } }
        }).png().toFile(stillPath);
        stills.push(stillPath);
      }

      const generator = new AIVideoGenerator({});
      const videoPath = path.join(dir, 'out.mp4');
      await generator.renderSlidesToVideo(stills, 6, videoPath);

      const stats = await fs.stat(videoPath);
      if (!stats.size) {
        throw new Error('Rendered slideshow video is empty');
      }

      // Silent fallback: an unusable audio path must still yield a playable output
      const finalPath = path.join(dir, 'final.mp4');
      await generator.addAudioToVideo(videoPath, path.join(dir, 'missing.mp3'), finalPath);
      const finalStats = await fs.stat(finalPath);
      if (!finalStats.size) {
        throw new Error('Silent-audio fallback did not produce a video');
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }

    this.logger.info('Slideshow renderer test completed successfully');
  }

  async testEvergreenTopics() {
    const { ContentStrategyAgent } = require('./agents/content-strategy-agent');
    const agent = new ContentStrategyAgent(null, {});
    agent.historicalPerformance = [];

    // Single scraped keywords must never become video topics
    agent.trendingTopics = [{ topic: 'crown', score: 5 }, { topic: 'official', score: 3 }];
    const fallback = agent.selectOptimalTopic();
    if (!fallback.topic.includes(' ') || fallback.topic.length < 8) {
      throw new Error(`Template mode produced a junk topic: "${fallback.topic}"`);
    }

    // A readable multi-word trend should be used when available
    agent.trendingTopics = [{ topic: 'artificial intelligence explained', score: 5 }];
    const readable = agent.selectOptimalTopic();
    if (readable.topic !== 'artificial intelligence explained') {
      throw new Error(`Readable trending topic was not selected: "${readable.topic}"`);
    }

    this.logger.info('Evergreen template topics test completed successfully');
  }

  async testWalkthroughModule() {
    const { SetupWalkthrough, AI_PROVIDER_GUIDE } = require('./walkthrough');
    const { PROVIDERS, GEMINI_MODELS, GEMINI_DEFAULT_MODEL } = require('./utils/ai-text-service');

    const walkthrough = new SetupWalkthrough();
    if (typeof walkthrough.run !== 'function') {
      throw new Error('SetupWalkthrough.run is not implemented');
    }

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

    if (
      JSON.stringify(AI_PROVIDER_GUIDE.gemini.models) !== JSON.stringify(GEMINI_MODELS) ||
      AI_PROVIDER_GUIDE.gemini.defaultModel !== GEMINI_DEFAULT_MODEL
    ) {
      throw new Error('Walkthrough Gemini models drifted from the runtime catalog');
    }

    for (const id of Object.keys(PROVIDERS)) {
      if (JSON.stringify(AI_PROVIDER_GUIDE[id].models) !== JSON.stringify(PROVIDERS[id].models)) {
        throw new Error(`Walkthrough provider "${id}" models drifted from the runtime catalog`);
      }
    }

    const currentOpenRouterModels = [
      'openai/gpt-5.6-sol',
      'anthropic/claude-fable-5',
      'google/gemini-3.7-flash',
      'moonshotai/kimi-k3',
      'z-ai/glm-5.3'
    ];
    if (JSON.stringify(PROVIDERS.openrouter.models) !== JSON.stringify(currentOpenRouterModels)) {
      throw new Error('OpenRouter curated models are not the verified current catalog');
    }

    this.logger.info('Walkthrough module test completed successfully');
  }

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

    // The 404 path hint must fit what is being probed: a ComfyUI base URL must
    // NOT end in /v1, so the advice given to text servers is actively wrong there
    const notFound = () => ({
      get: async () => {
        const error = new Error('Request failed with status code 404');
        error.response = { status: 404 };
        throw error;
      }
    });
    const comfy404 = await probeLocalImage('comfyui', 'http://127.0.0.1:8188', notFound());
    if (!/ComfyUI/.test(comfy404.error) || /usually end in \/v1/.test(comfy404.error)) {
      throw new Error(`A ComfyUI 404 must not advise a /v1 suffix, got: ${comfy404.error}`);
    }
    const text404 = await probeLocalText('http://localhost:11434/v1', '', notFound());
    if (!/usually end in \/v1/.test(text404.error)) {
      throw new Error(`A text-server 404 must still suggest the /v1 suffix, got: ${text404.error}`);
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

  async testLocalImageBackends() {
    const fs = require('fs').promises;
    const os = require('os');
    const { resolveLocalImageConfig, generateLocalImage, probeLocalImage } = require('./utils/local-providers');
    const { AIVideoGenerator } = require('./utils/ai-video-generator');

    const envKeys = [
      'LOCAL_IMAGE_BACKEND', 'LOCAL_IMAGE_BASE_URL', 'LOCAL_IMAGE_MODEL', 'LOCAL_IMAGE_SIZE',
      'LOCAL_IMAGE_STEPS', 'LOCAL_IMAGE_CFG_SCALE', 'LOCAL_IMAGE_NEGATIVE_PROMPT',
      'LOCAL_IMAGE_SAMPLER', 'LOCAL_IMAGE_TIMEOUT_MS', 'COMFYUI_WORKFLOW_PATH',
      'LOCAL_TTS_BASE_URL', 'OPENAI_API_KEY', 'GEMINI_API_KEY'
    ];
    const savedEnv = {};
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lumen-local-image-'));
    // Anything the pipeline writes to its real output folders during this test
    const strays = [];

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
      if (fromCreds.sampler !== 'DPM++ 2M') throw new Error('The default SD sampler must be applied');

      // LOCAL_IMAGE_SAMPLER fills in when credentials do not name a sampler
      process.env.LOCAL_IMAGE_SAMPLER = 'Euler a';
      const envSampler = resolveLocalImageConfig({
        localMedia: { image: { backend: 'sdwebui', baseURL: 'http://127.0.0.1:7860' } }
      });
      if (envSampler.sampler !== 'Euler a') throw new Error('LOCAL_IMAGE_SAMPLER was not applied');

      // Credentials win over the environment for every field, not just the base URL
      process.env.LOCAL_IMAGE_BACKEND = 'comfyui';
      process.env.LOCAL_IMAGE_BASE_URL = 'http://127.0.0.1:8188';
      process.env.LOCAL_IMAGE_MODEL = 'env-checkpoint.safetensors';
      process.env.LOCAL_IMAGE_SIZE = '512x512';
      process.env.LOCAL_IMAGE_STEPS = '8';
      process.env.LOCAL_IMAGE_CFG_SCALE = '2';
      process.env.LOCAL_IMAGE_NEGATIVE_PROMPT = 'env-negative';
      const bothSet = resolveLocalImageConfig({
        localMedia: {
          image: {
            backend: 'sdwebui', baseURL: 'http://127.0.0.1:7860', model: 'creds.safetensors',
            width: 1344, height: 768, steps: 30, cfgScale: 7,
            negativePrompt: 'creds-negative', sampler: 'DPM++ 2M SDE'
          }
        }
      });
      const credsWin = {
        backend: 'sdwebui', baseURL: 'http://127.0.0.1:7860', model: 'creds.safetensors',
        width: 1344, height: 768, steps: 30, cfgScale: 7,
        negativePrompt: 'creds-negative', sampler: 'DPM++ 2M SDE'
      };
      for (const [key, expected] of Object.entries(credsWin)) {
        if (bothSet[key] !== expected) {
          throw new Error(`With credentials and env both set, credentials must win for "${key}" — got ${bothSet[key]}`);
        }
      }
      for (const key of [
        'LOCAL_IMAGE_BACKEND', 'LOCAL_IMAGE_BASE_URL', 'LOCAL_IMAGE_MODEL', 'LOCAL_IMAGE_SIZE',
        'LOCAL_IMAGE_STEPS', 'LOCAL_IMAGE_CFG_SCALE', 'LOCAL_IMAGE_NEGATIVE_PROMPT', 'LOCAL_IMAGE_SAMPLER'
      ]) {
        delete process.env[key];
      }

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

      // The openai-compat probe branch (the foundation task covered sdwebui and comfyui only)
      const compatProbeHttp = { get: async () => ({ data: { data: [{ id: 'sd-turbo' }] } }) };
      const compatProbe = await probeLocalImage('openai-compat', 'http://127.0.0.1:8080/v1', compatProbeHttp);
      if (!compatProbe.ok || compatProbe.models[0] !== 'sd-turbo') {
        throw new Error('probeLocalImage did not parse the openai-compat model list');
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
      strays.push(...assets);
      if (!assets.length || !assets[0].endsWith('.png')) {
        throw new Error('generateVisualAssets must produce real images from a local-only setup');
      }

      // ...and neither must the thumbnail: its provider guard is a separate one,
      // and a simulated .info file gets recorded as a real AI-generated thumbnail.
      const thumbnail = await generator.generateThumbnail({ title: 'A Local Thumbnail' }, 'modern');
      if (thumbnail && thumbnail.path) strays.push(thumbnail.path);
      if (thumbnail.simulated) {
        throw new Error('generateThumbnail must not simulate when a local image backend is configured');
      }
      if (!thumbnail.path.endsWith('.png')) {
        throw new Error(`generateThumbnail must produce a real image, got ${thumbnail.path}`);
      }
      if (!(await fs.readFile(thumbnail.path)).equals(png)) {
        throw new Error('generateThumbnail did not reach the local image backend');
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

      // A transport failure at generation time gets the same plain-language
      // translation the setup probes give, not a raw socket error
      const refusedHttp = {
        post: async () => {
          const error = new Error('connect ECONNREFUSED 127.0.0.1:7860');
          error.code = 'ECONNREFUSED';
          throw error;
        }
      };
      let refusedMessage = '';
      try {
        await generateLocalImage(sdConfig, 'x', path.join(tempDir, 'refused.png'), refusedHttp);
      } catch (error) {
        refusedMessage = error.message;
      }
      if (!/listening/i.test(refusedMessage) || !/Stable Diffusion WebUI/.test(refusedMessage)) {
        throw new Error(`A refused connection must be translated at generation time, got: ${refusedMessage}`);
      }

      // ...while the adapters' own polished messages must survive untranslated
      let stillDescriptive = '';
      try {
        await generateLocalImage(sdConfig, 'x', path.join(tempDir, 'empty2.png'), emptyHttp);
      } catch (error) {
        stillDescriptive = error.message;
      }
      if (!/returned no image data/i.test(stillDescriptive)) {
        throw new Error(`Existing adapter messages must survive the translation, got: ${stillDescriptive}`);
      }
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
      // Real output folders must not accumulate a file on every test run
      for (const stray of strays) {
        await fs.unlink(stray).catch(() => {});
      }
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }

    this.logger.info('Local image backend test completed successfully');
  }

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

    // Every token in the exported list must actually substitute. The regex is
    // derived from the list; this catches anyone re-hardcoding one of the two.
    const inlineValues = {};
    COMFY_TOKENS.forEach((token, index) => { inlineValues[token] = `value-${index}`; });
    const inlineGraph = { 1: { inputs: { text: COMFY_TOKENS.map(token => `before ${token} after`).join(' | ') } } };
    const inlineDone = JSON.stringify(patchComfyWorkflow(inlineGraph, inlineValues));
    for (const token of COMFY_TOKENS) {
      if (inlineDone.includes(token)) {
        throw new Error(`The substitution pattern does not cover ${token} — it drifted from COMFY_TOKENS`);
      }
    }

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

    // Same isolation as testLocalImageBackends: a LOCAL_IMAGE_* value in the
    // caller's environment must not leak into what these resolvers produce.
    const envKeys = [
      'LOCAL_IMAGE_BACKEND', 'LOCAL_IMAGE_BASE_URL', 'LOCAL_IMAGE_MODEL', 'LOCAL_IMAGE_SIZE',
      'LOCAL_IMAGE_STEPS', 'LOCAL_IMAGE_CFG_SCALE', 'LOCAL_IMAGE_NEGATIVE_PROMPT',
      'LOCAL_IMAGE_SAMPLER', 'LOCAL_IMAGE_TIMEOUT_MS', 'COMFYUI_WORKFLOW_PATH'
    ];
    const savedEnv = {};
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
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

      // A dropped connection mid-render must be retried until the deadline
      // rather than escaping as a raw axios error and losing the job
      let flakyPolls = 0;
      const flakyHttp = {
        post: async () => ({ data: { prompt_id: 'flaky' } }),
        get: async (url, config2) => {
          if (url.includes('/history/')) {
            flakyPolls++;
            if (flakyPolls === 1) {
              const error = new Error('socket hang up');
              error.code = 'ECONNRESET';
              throw error;
            }
            return {
              data: {
                flaky: { outputs: { 9: { images: [{ filename: 'out_002.png', subfolder: '', type: 'output' }] } } }
              }
            };
          }
          if (config2.responseType !== 'arraybuffer') throw new Error('The image fetch must use arraybuffer');
          return { data: png };
        }
      };
      const flakyOut = path.join(tempDir, 'flaky.png');
      await generateLocalImage(config, 'x', flakyOut, flakyHttp);
      if (flakyPolls < 2) throw new Error('A transient poll failure must be retried, not fatal');
      if (!(await fs.readFile(flakyOut)).equals(png)) {
        throw new Error('A job that survived a transient poll failure must still be written');
      }

      // ...but a poll that never recovers reports the translated transport cause
      const deadHttp = {
        post: async () => ({ data: { prompt_id: 'dead' } }),
        get: async () => {
          const error = new Error('connect ECONNREFUSED 127.0.0.1:8188');
          error.code = 'ECONNREFUSED';
          throw error;
        }
      };
      let deadMessage = '';
      try {
        await generateLocalImage({ ...config, timeoutMs: 10 }, 'x', path.join(tempDir, 'dead.png'), deadHttp);
      } catch (error) {
        deadMessage = error.message;
      }
      if (!/listening/i.test(deadMessage) || !/ComfyUI/.test(deadMessage)) {
        throw new Error(`A poll loop that never recovers must explain itself, got: ${deadMessage}`);
      }
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }

    this.logger.info('ComfyUI backend test completed successfully');
  }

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

      // Credentials win when both are configured
      process.env.LOCAL_TTS_MODEL = 'env-tts';
      const bothSet = resolveLocalTTSConfig({
        localMedia: { tts: { baseURL: 'http://127.0.0.1:8000/v1', model: 'creds-tts', voice: 'shimmer' } }
      });
      const ttsCredsWin = { baseURL: 'http://127.0.0.1:8000/v1', model: 'creds-tts', voice: 'shimmer' };
      for (const [key, expected] of Object.entries(ttsCredsWin)) {
        if (bothSet[key] !== expected) {
          throw new Error(`With credentials and env both set, credentials must win for "${key}" — got ${bothSet[key]}`);
        }
      }
      for (const key of ['LOCAL_TTS_BASE_URL', 'LOCAL_TTS_VOICE', 'LOCAL_TTS_MODEL']) delete process.env[key];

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

      // ...and with nothing to fall back to, the real cause must surface instead
      // of a simulated .info path the pipeline records as a real .mp3
      const localOnly = new AIVideoGenerator(
        { localMedia: { tts: { baseURL: 'http://127.0.0.1:8000/v1' } } },
        { http: failing }
      );
      const soloPath = path.join(tempDir, 'solo.mp3');
      let surfaced = '';
      try {
        await localOnly.generateTTSAudio('x', soloPath);
      } catch (error) {
        surfaced = error.message;
      }
      if (!/tts down/.test(surfaced)) {
        throw new Error(`A local-only narration failure must surface its cause, got: ${surfaced}`);
      }
      let simulated = true;
      try {
        await fs.access(soloPath + '.info');
      } catch (error) {
        simulated = false;
      }
      if (simulated) throw new Error('A local-only narration failure must not write a simulated .info file');

      // A transport failure gets the setup-time translation, not a raw socket error
      const refused = {
        post: async () => {
          const error = new Error('connect ECONNREFUSED 127.0.0.1:8000');
          error.code = 'ECONNREFUSED';
          throw error;
        }
      };
      let refusedMessage = '';
      try {
        await generateLocalTTS(config, 'x', path.join(tempDir, 'refused.mp3'), refused);
      } catch (error) {
        refusedMessage = error.message;
      }
      if (!/listening/i.test(refusedMessage) || !/narration server/i.test(refusedMessage)) {
        throw new Error(`A refused narration connection must be translated, got: ${refusedMessage}`);
      }

      // ...while the adapter's own polished message survives untranslated
      let stillDescriptive = '';
      try {
        await generateLocalTTS(config, 'x', path.join(tempDir, 'empty2.mp3'), emptyHttp);
      } catch (error) {
        stillDescriptive = error.message;
      }
      if (!/returned empty audio/i.test(stillDescriptive)) {
        throw new Error(`Existing adapter messages must survive the translation, got: ${stillDescriptive}`);
      }
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }

    this.logger.info('Local narration test completed successfully');
  }

  // The two setup surfaces and the two capability summaries, driven with a
  // scripted inquirer so the interactive paths are actually covered.
  async testLocalMediaSetupSurfaces() {
    const inquirer = require('inquirer');
    const { SetupWalkthrough } = require('./walkthrough');
    const { YouTubeAutomationAgent } = require('./index');

    const envKeys = [
      'LOCAL_IMAGE_BACKEND', 'LOCAL_IMAGE_BASE_URL', 'LOCAL_IMAGE_MODEL', 'LOCAL_IMAGE_SIZE',
      'LOCAL_IMAGE_STEPS', 'LOCAL_IMAGE_CFG_SCALE', 'LOCAL_IMAGE_NEGATIVE_PROMPT',
      'LOCAL_IMAGE_SAMPLER', 'LOCAL_IMAGE_TIMEOUT_MS', 'COMFYUI_WORKFLOW_PATH',
      'LOCAL_TTS_BASE_URL', 'LOCAL_TTS_MODEL', 'LOCAL_TTS_VOICE',
      'LOCAL_AI_BASE_URL', 'LOCAL_AI_MODEL', 'LOCAL_AI_API_KEY',
      'OPENAI_API_KEY', 'GEMINI_API_KEY', 'ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID',
      'AZURE_SPEECH_KEY'
    ];
    const savedEnv = {};
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    // Scripted answers keyed by prompt name. The last answer for a name repeats,
    // and an unscripted prompt fails loudly instead of returning undefined.
    const realPrompt = inquirer.prompt;
    const asked = [];
    const drive = (script) => {
      const queues = {};
      for (const [name, value] of Object.entries(script)) {
        queues[name] = Array.isArray(value) ? [...value] : [value];
      }
      inquirer.prompt = async (questions) => {
        const list = Array.isArray(questions) ? questions : [questions];
        const answers = {};
        for (const question of list) {
          asked.push(question);
          const queue = queues[question.name];
          if (!queue || !queue.length) {
            throw new Error(`Unscripted wizard prompt: "${question.name}" (${question.message})`);
          }
          answers[question.name] = queue.length > 1 ? queue.shift() : queue[0];
        }
        return answers;
      };
    };

    // Hand-tuned values no wizard prompts for — these are what must survive
    const tuned = () => ({
      backend: 'sdwebui',
      baseURL: 'http://127.0.0.1:7860',
      model: 'hand-picked.safetensors',
      width: 1024,
      height: 576,
      steps: 42,
      cfgScale: 4.5,
      negativePrompt: 'watermark',
      sampler: 'Euler a',
      workflowPath: '/tmp/my-workflow.json'
    });
    const dead = 'http://127.0.0.1:9'; // the discard port: nothing is listening

    try {
      // ── Capability summaries must credit local media ─────────────────────
      const walkthrough = new SetupWalkthrough();
      const none = walkthrough.mediaCapabilities({});
      if (none.hasImages || none.hasTTS) {
        throw new Error('With nothing configured, neither media capability may report available');
      }
      const local = walkthrough.mediaCapabilities({
        localMedia: {
          image: { backend: 'sdwebui', baseURL: 'http://127.0.0.1:7860' },
          tts: { baseURL: 'http://127.0.0.1:8000/v1' }
        }
      });
      if (!local.hasImages || !local.hasTTS) {
        throw new Error('A local image/voice server must satisfy the walkthrough capability summary');
      }

      process.env.LOCAL_IMAGE_BACKEND = 'sdwebui';
      process.env.LOCAL_IMAGE_BASE_URL = 'http://127.0.0.1:7860';
      process.env.LOCAL_TTS_BASE_URL = 'http://127.0.0.1:8000/v1';
      const fromEnv = walkthrough.mediaCapabilities({});
      if (!fromEnv.hasImages || !fromEnv.hasTTS) {
        throw new Error('LOCAL_IMAGE_* / LOCAL_TTS_* configuration must satisfy the summary too');
      }
      for (const key of ['LOCAL_IMAGE_BACKEND', 'LOCAL_IMAGE_BASE_URL', 'LOCAL_TTS_BASE_URL']) {
        delete process.env[key];
      }

      // Azure Speech has no branch in generateTTSAudio, so storing its key must
      // not make the summary promise narration it would only simulate.
      const azureCreds = walkthrough.mediaCapabilities({
        azureSpeech: { subscriptionKey: 'azure-key', region: 'eastus' }
      });
      if (azureCreds.hasTTS) {
        throw new Error('Azure Speech credentials alone must not satisfy the narration capability');
      }
      process.env.AZURE_SPEECH_KEY = 'azure-key';
      const azureEnv = walkthrough.mediaCapabilities({});
      if (azureEnv.hasTTS) {
        throw new Error('AZURE_SPEECH_KEY alone must not satisfy the narration capability');
      }
      delete process.env.AZURE_SPEECH_KEY;

      // A reachable narration provider still has to count.
      const elevenLabs = walkthrough.mediaCapabilities({ elevenLabs: { apiKey: 'el-key' } });
      if (!elevenLabs.hasTTS) {
        throw new Error('An ElevenLabs key must still satisfy the narration capability');
      }

      const agent = new YouTubeAutomationAgent();
      agent.credentials = {
        credentials: {
          localMedia: {
            image: { backend: 'comfyui', baseURL: 'http://127.0.0.1:8188', model: 'sdxl.safetensors' },
            tts: { baseURL: 'http://127.0.0.1:8000/v1' }
          }
        },
        tokens: {},
        hasAITextProvider: () => true
      };
      const summary = await agent.logCapabilitySummary();
      if (!summary.hasImages) throw new Error('The startup summary must credit a local image backend');
      if (!summary.hasTTS) throw new Error('The startup summary must credit a local voice server');

      // ── The guided walkthrough: merge, save-after-failed-probe, removal ──
      const guided = new SetupWalkthrough();
      let saves = 0;
      guided.cm.saveCredentials = async () => { saves++; };
      guided.cm.credentials = {
        localMedia: {
          image: tuned(),
          tts: { baseURL: 'http://127.0.0.1:8000/v1', model: 'tts-1', voice: 'alloy' }
        }
      };
      drive({
        wanted: true,
        backendId: 'sdwebui',
        baseURL: dead,
        proceed: true,   // a probe is discovery: it may be overridden explicitly
        wantsTTS: false,
        removeTTS: true  // and "no" must be able to retire a stored server
      });
      await guided.stepLocalMedia();

      const merged = guided.cm.credentials.localMedia.image;
      if (merged.baseURL !== dead) throw new Error('The walkthrough did not save the new image base URL');
      if (!saves) throw new Error('The walkthrough did not persist its changes');
      for (const [key, expected] of Object.entries(tuned())) {
        if (key === 'baseURL') continue;
        if (merged[key] !== expected) {
          throw new Error(`The walkthrough discarded localMedia.image.${key}: ${merged[key]} !== ${expected}`);
        }
      }
      if (guided.cm.credentials.localMedia.tts) {
        throw new Error('Answering "no" to a voice server must be able to remove the stored one');
      }

      // ── The walkthrough's ComfyUI checkpoint prompt must reject empty input ──
      asked.length = 0;
      const comfy = new SetupWalkthrough();
      comfy.cm.saveCredentials = async () => {};
      comfy.cm.credentials = { localMedia: { image: tuned() } };
      drive({
        wanted: true,
        backendId: 'comfyui',
        baseURL: dead,
        proceed: true,
        model: 'chosen.safetensors',
        workflowPath: '',
        wantsTTS: false
      });
      await comfy.stepLocalMedia();

      const checkpointPrompt = asked.find(question => question.name === 'model' && question.type === 'input');
      if (!checkpointPrompt || typeof checkpointPrompt.validate !== 'function') {
        throw new Error('The ComfyUI checkpoint prompt must validate its input');
      }
      if (checkpointPrompt.validate('   ') === true || checkpointPrompt.validate('sdxl') !== true) {
        throw new Error('The ComfyUI checkpoint prompt must reject an empty checkpoint name');
      }
      const comfyImage = comfy.cm.credentials.localMedia.image;
      if (comfyImage.backend !== 'comfyui' || comfyImage.model !== 'chosen.safetensors') {
        throw new Error('The walkthrough did not apply the newly chosen ComfyUI checkpoint');
      }
      if (comfyImage.steps !== 42 || comfyImage.sampler !== 'Euler a') {
        throw new Error('Switching backends must not revert hand-tuned image settings');
      }

      // A voice server that never implements GET /v1/models must still be
      // configurable: generation only needs POST /audio/speech
      const voiceOnly = new SetupWalkthrough();
      voiceOnly.cm.saveCredentials = async () => {};
      voiceOnly.cm.credentials = {};
      drive({
        wanted: true,
        backendId: null,
        wantsTTS: true,
        baseURL: dead,
        proceed: true,
        model: 'kokoro',
        voice: 'af_sky'
      });
      await voiceOnly.stepLocalMedia();
      const savedVoice = (voiceOnly.cm.credentials.localMedia || {}).tts;
      if (!savedVoice || savedVoice.baseURL !== dead || savedVoice.model !== 'kokoro') {
        throw new Error('A voice server whose probe failed must still be saveable after an explicit confirm');
      }

      const retired = new SetupWalkthrough();
      retired.cm.saveCredentials = async () => {};
      retired.cm.credentials = { localMedia: { image: tuned() } };
      drive({ wanted: false, remove: true });
      await retired.stepLocalMedia();
      if (retired.cm.credentials.localMedia) {
        throw new Error('Answering "no" must be able to remove the stored local media configuration');
      }

      // ── The classic wizard: refuse an unreachable text server ────────────
      const cm = new CredentialManager();
      cm.credentials = {};
      let cmSaves = 0;
      cm.saveCredentials = async () => { cmSaves++; };
      // "model" is scripted only so that a regression which walks past the failed
      // probe reaches the save and trips the assertions below
      drive({ baseURL: dead, apiKey: '', retry: false, model: 'llama3.3' });
      await cm.setupLocalTextCredentials('ollama');
      if (cm.credentials.aiProvider) {
        throw new Error('A local text server that failed its probe must not be saved');
      }
      if (cmSaves !== 0) throw new Error('A refused local text probe must not write credentials');

      // ── The classic wizard: merge image settings, including workflowPath ──
      const cmMedia = new CredentialManager();
      cmMedia.saveCredentials = async () => {};
      cmMedia.credentials = {
        localMedia: { image: { ...tuned(), backend: 'comfyui', baseURL: 'http://127.0.0.1:8188' } }
      };
      drive({ configure: true, backendId: 'sdwebui', baseURL: dead, configureTTS: false });
      await cmMedia.setupLocalMediaCredentials();

      const cmImage = cmMedia.credentials.localMedia.image;
      if (cmImage.workflowPath !== '/tmp/my-workflow.json') {
        throw new Error('The classic wizard dropped a custom ComfyUI workflow path');
      }
      if (cmImage.steps !== 42 || cmImage.negativePrompt !== 'watermark' || cmImage.sampler !== 'Euler a') {
        throw new Error('The classic wizard discarded hand-tuned image settings');
      }
      if (cmImage.backend !== 'sdwebui' || cmImage.baseURL !== dead) {
        throw new Error('The classic wizard did not apply the newly chosen backend');
      }

      const cmRemove = new CredentialManager();
      cmRemove.saveCredentials = async () => {};
      cmRemove.credentials = { localMedia: { tts: { baseURL: 'http://127.0.0.1:8000/v1' } } };
      drive({ configure: false, remove: true });
      await cmRemove.setupLocalMediaCredentials();
      if (cmRemove.credentials.localMedia) {
        throw new Error('The classic wizard must be able to remove a stored local media configuration');
      }
    } finally {
      inquirer.prompt = realPrompt;
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }

    this.logger.info('Local media setup surfaces test completed successfully');
  }

  async testLogger() {
    const testLogger = new Logger('TestLogger');
    
    testLogger.info('Test info message');
    testLogger.warn('Test warning message');
    testLogger.success('Test success message');
    
    // Test timer
    const timer = testLogger.startTimer('Test Operation');
    await new Promise(resolve => setTimeout(resolve, 100));
    timer.end();
    
    this.logger.info('Logger test completed successfully');
  }

  async testDirectories() {
    const fs = require('fs').promises;
    
    const requiredDirs = [
      'config',
      'logs', 
      'data',
      'agents',
      'database',
      'utils',
      'schedules'
    ];

    for (const dir of requiredDirs) {
      const dirPath = path.join(__dirname, dir);
      await fs.access(dirPath);
    }

    this.logger.info('Directory structure test completed successfully');
  }

  async testAgentLoading() {
    // Test that agent files can be loaded
    const agentFiles = [
      './agents/content-strategy-agent',
      './agents/script-writer-agent',
      './agents/thumbnail-designer-agent',
      './agents/seo-optimizer-agent',
      './agents/production-management-agent',
      './agents/publishing-scheduling-agent',
      './agents/analytics-optimization-agent'
    ];

    for (const agentFile of agentFiles) {
      try {
        require(agentFile);
      } catch (error) {
        throw new Error(`Failed to load ${agentFile}: ${error.message}`);
      }
    }

    this.logger.info('Agent loading test completed successfully');
  }

  async testConfiguration() {
    const fs = require('fs').promises;
    
    // Check package.json
    const packageJson = JSON.parse(await fs.readFile('package.json', 'utf8'));
    if (!packageJson.name || !packageJson.dependencies) {
      throw new Error('Invalid package.json');
    }

    // Check if main index file exists
    await fs.access('./index.js');

    // The startup banner must report the real version. It was hardcoded to "v2.0"
    // through v2.4.0, so bug reports pasted a version that was four releases stale.
    const indexSource = await fs.readFile('index.js', 'utf8');
    const hardcodedBanner = indexSource.match(/YouTube Automation Agent v[\d.]/);
    if (hardcodedBanner) {
      throw new Error(
        `Startup banner hardcodes a version ("${hardcodedBanner[0]}") — interpolate package.json's version instead`
      );
    }
    if (!indexSource.includes('YouTube Automation Agent v${version}')) {
      throw new Error('Startup banner does not report the package.json version');
    }

    // package.json and package-lock.json drifted apart before v2.4.1; keep them aligned
    const lockJson = JSON.parse(await fs.readFile('package-lock.json', 'utf8'));
    if (lockJson.version !== packageJson.version) {
      throw new Error(
        `package-lock.json version (${lockJson.version}) does not match package.json (${packageJson.version})`
      );
    }

    this.logger.info('Configuration test completed successfully');
  }
}

// Run tests if called directly
if (require.main === module) {
  const tester = new SystemTest();
  tester.runAllTests()
    .then(success => process.exit(success ? 0 : 1))
    .catch(error => {
      console.error(chalk.red('Test runner failed:'), error);
      process.exit(1);
    });
}

module.exports = { SystemTest };
