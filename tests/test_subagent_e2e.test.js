const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { spawnSync } = require('node:child_process');

const subagent = require('../scripts/subagent.js');

const SUBAGENT_JS = path.resolve(__dirname, '../scripts/subagent.js');
const PS1_WRAPPER = path.resolve(__dirname, '../scripts/Invoke-Subagent.ps1');
const PRELOAD_PATH = path.resolve(__dirname, './fixtures/mock_fetch_preload.cjs').replace(/\\/g, '/');

function makeTempEnv(rules) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-e2e-'));
  const configFile = path.join(dir, 'mock_config.json');
  const traceFile = path.join(dir, 'mock_trace.jsonl');
  const stateFile = path.join(dir, 'mock_state.json');
  fs.writeFileSync(configFile, JSON.stringify({ rules }, null, 2), 'utf8');
  const baseEnv = { ...process.env };
  for (const key of Object.keys(baseEnv)) {
    if (
      key.startsWith('SUBAGENT_') ||
      ['OPENROUTER_API_KEY', 'GROQ_API_KEY', 'MISTRAL_API_KEY', 'GEMINI_API_KEY', 'NODE_OPTIONS'].includes(key)
    ) {
      delete baseEnv[key];
    }
  }
  return {
    dir,
    traceFile,
    env: {
      ...baseEnv,
      SUBAGENT_CACHE_DIR: dir,
      SUBAGENT_MOCK_CONFIG: configFile,
      SUBAGENT_MOCK_TRACE: traceFile,
      SUBAGENT_MOCK_STATE: stateFile,
      SUBAGENT_RETRY_BASE_DELAY_MS: '10',
      SUBAGENT_RETRY_MAX_DELAY_MS: '50',
      SUBAGENT_RETRY_AFTER_CAP_MS: '100',
      OPENROUTER_API_KEY: 'or-e2e-key',
      GROQ_API_KEY: 'groq-e2e-key',
      MISTRAL_API_KEY: 'mistral-e2e-key',
      GEMINI_API_KEY: 'gemini-e2e-key',
      NODE_OPTIONS: `--require "${PRELOAD_PATH}"`
    },
    readTrace() {
      if (!fs.existsSync(traceFile)) return [];
      return fs.readFileSync(traceFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
    },
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

function defaultCatalogRules({ onlyLowQuality = false, refreshFail = false } = {}) {
  const models = onlyLowQuality
    ? [
        {
          id: 'google/gemma-4-26b-a4b-it:free',
          name: 'Gemma 26B A4B',
          created: 1775227989,
          context_length: 262144,
          pricing: { prompt: '0', completion: '0' },
          architecture: { input_modalities: ['text'], output_modalities: ['text'] },
          description: 'Gemma 4 26B A4B IT'
        },
        {
          id: 'openrouter/free',
          name: 'Free Router',
          created: 1769917427,
          context_length: 200000,
          pricing: { prompt: '0', completion: '0' },
          architecture: { input_modalities: ['text'], output_modalities: ['text'] },
          description: 'openrouter/free is a router'
        }
      ]
    : [
        {
          id: 'google/lyria-4',
          name: 'Lyria 4',
          created: 1797376078,
          context_length: 1048576,
          pricing: { prompt: '0', completion: '0', audio: '0.10' },
          architecture: { input_modalities: ['text'], output_modalities: ['audio'], modality: 'text->audio' }
        },
        {
          id: 'nvidia/nemotron-3-ultra-550b-a55b:free',
          name: 'Nemotron 3 Ultra',
          created: 1780551208,
          context_length: 1000000,
          pricing: { prompt: '0', completion: '0' },
          reasoning: { default_enabled: true },
          architecture: { input_modalities: ['text'], output_modalities: ['text'] },
          description: '550B total reasoning model'
        },
        {
          id: 'liquid/lfm-3-1.7b:free',
          name: 'LFM 1.7B',
          created: 1794009477,
          context_length: 262144,
          pricing: { prompt: '0', completion: '0' },
          reasoning: { default_enabled: true },
          architecture: { input_modalities: ['text'], output_modalities: ['text'] },
          description: '1.7B-parameter text model'
        }
      ];

  const rules = [];
  if (refreshFail) {
    rules.push({ urlIncludes: 'openrouter.ai/api/v1/models', status: 503, body: { error: { message: 'Catalog down' } } });
  } else {
    rules.push({ urlIncludes: 'openrouter.ai/api/v1/models', status: 200, body: { data: models } });
  }

  if (onlyLowQuality) {
    rules.push({ urlIncludes: 'api.groq.com/openai/v1/models', status: 200, body: { data: [{ id: 'openai/gpt-oss-120b', quality_score: 70 }] } });
    rules.push({ urlIncludes: 'api.mistral.ai/v1/models', status: 200, body: { data: [{ id: 'codestral-latest', quality_score: 75, capabilities: { completion_chat: true } }] } });
    rules.push({ urlIncludes: 'generativelanguage.googleapis.com/v1beta/models', status: 200, body: { models: [{ name: 'models/gemini-3.8-flash', quality_score: 72, supportedGenerationMethods: ['generateContent'] }] } });
  } else {
    rules.push({ urlIncludes: 'api.groq.com/openai/v1/models', status: 200, body: { data: [{ id: 'openai/gpt-oss-120b', context_window: 131072 }] } });
    rules.push({ urlIncludes: 'api.mistral.ai/v1/models', status: 200, body: { data: [{ id: 'codestral-latest', capabilities: { completion_chat: true } }] } });
    rules.push({ urlIncludes: 'generativelanguage.googleapis.com/v1beta/models', status: 200, body: { models: [{ name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] }] } });
  }
  return rules;
}

test('E2E Node CLI & PowerShell: help, usage, list-models, refresh-models, and exit-code propagation', () => {
  // 1. Real --help (no mock preload)
  const nodeHelp = spawnSync('node', [SUBAGENT_JS, '--help'], { encoding: 'utf8', timeout: 10000 });
  assert.equal(nodeHelp.status, 0);
  assert.ok(nodeHelp.stdout.includes('--min-quality'));

  const psHelp = spawnSync('pwsh', ['-NoProfile', '-File', PS1_WRAPPER, '-Help'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(psHelp.status, 0);
  assert.ok(psHelp.stdout.includes('--approval-ref'));

  // 2. Mocked --list-models, --refresh-models (success and failure exit 1 propagation)
  const mockOk = makeTempEnv(defaultCatalogRules());
  try {
    const psList = spawnSync('pwsh', ['-NoProfile', '-File', PS1_WRAPPER, '-ListModels', '-Sort', 'latest', '-Json'], {
      encoding: 'utf8', env: mockOk.env, timeout: 15000
    });
    assert.equal(psList.status, 0, psList.stderr);
    const listed = JSON.parse(psList.stdout);
    assert.equal(listed.threshold, 90);
    assert.equal(listed.models[0].id, 'nvidia/nemotron-3-ultra-550b-a55b:free');
    assert.ok(!listed.models.some(m => m.id === 'google/lyria-4'));

    const psRefresh = spawnSync('pwsh', ['-NoProfile', '-File', PS1_WRAPPER, '-RefreshModels', '-Json'], {
      encoding: 'utf8', env: mockOk.env, timeout: 15000
    });
    assert.equal(psRefresh.status, 0, psRefresh.stderr);
    assert.equal(JSON.parse(psRefresh.stdout).status, 'refreshed');
  } finally {
    mockOk.cleanup();
  }

  // Failing refresh must propagate non-zero exit code through Invoke-Subagent.ps1!
  const mockFail = makeTempEnv(defaultCatalogRules({ refreshFail: true }));
  try {
    const psFailRefresh = spawnSync('pwsh', ['-NoProfile', '-File', PS1_WRAPPER, '-RefreshModels'], {
      encoding: 'utf8', env: mockFail.env, timeout: 15000
    });
    assert.equal(psFailRefresh.status, 1, `Expected exit 1 on failed refresh, got ${psFailRefresh.status}`);
  } finally {
    mockFail.cleanup();
  }
});

test('E2E Node CLI & PowerShell: argument forwarding with spaces/quotes, maxTokens, retry & cascade', () => {
  const mock = makeTempEnv([
    ...defaultCatalogRules(),
    // Groq router returns valid codestral-latest for code task
    { urlIncludes: 'api.groq.com/openai/v1/chat/completions', model: 'qwen/qwen3.8-27b', status: 200, body: { choices: [{ message: { content: 'codestral-latest' } }] } },
    // First attempt on Mistral fails 429 then 502 (exhausts retries), cascades to OpenRouter
    {
      urlIncludes: 'api.mistral.ai/v1/chat/completions',
      sequence: [
        { status: 429, headers: { 'retry-after': '0' }, body: { error: { message: 'rate limit' } } },
        { status: 502, body: { error: { message: 'upstream gateway down' } } }
      ]
    },
    {
      urlIncludes: 'openrouter.ai/api/v1/chat/completions',
      status: 200,
      body: { choices: [{ message: { content: 'cascade-code-success' } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
    },
    {
      urlIncludes: 'api.groq.com/openai/v1/chat/completions',
      model: 'openai/gpt-oss-120b',
      status: 200,
      body: { choices: [{ message: { content: 'groq-ask-success' } }] }
    }
  ]);

  try {
    // 1. PowerShell code task with spaces, quotes, MaxTokens=2048, MaxRetries=1
    const trickyPrompt = 'Write function "safe add" with spaces & symbols!';
    const psCode = spawnSync('pwsh', [
      '-NoProfile', '-File', PS1_WRAPPER,
      '-Task', 'code',
      '-Prompt', trickyPrompt,
      '-Router', 'groq',
      '-MaxTokens', '2048',
      '-MaxRetries', '1',
      '-Json'
    ], { encoding: 'utf8', env: mock.env, timeout: 15000 });

    assert.equal(psCode.status, 0, psCode.stderr);
    const parsed = JSON.parse(psCode.stdout);
    assert.equal(parsed.status, 'succeeded');
    assert.equal(parsed.providerKey, 'openrouter');
    assert.equal(parsed.cascaded, true);
    assert.ok(psCode.stderr.includes('[Retry]') && psCode.stderr.includes('[Cascade]'));

    const trace = mock.readTrace();
    const completionTrace = trace.find(t => t.url.includes('openrouter.ai/api/v1/chat/completions'));
    assert.equal(completionTrace.maxTokens, 2048);

    // 2. Default maxTokens (4096) without -MaxTokens override in PowerShell
    const psDefault = spawnSync('pwsh', [
      '-NoProfile', '-File', PS1_WRAPPER,
      '-Task', 'ask',
      '-Prompt', 'Check default max tokens',
      '-Router', 'direct',
      '-Json'
    ], { encoding: 'utf8', env: mock.env, timeout: 15000 });

    assert.equal(psDefault.status, 0, psDefault.stderr);
    const groqTrace = mock.readTrace().find(t => t.model === 'openai/gpt-oss-120b');
    assert.equal(groqTrace.maxTokens, 4096);

    // 2b. Compress task honors default (1024) and explicit --max-tokens (512), plus research & review tasks
    const psCompressDefault = spawnSync('pwsh', [
      '-NoProfile', '-File', PS1_WRAPPER,
      '-Task', 'compress',
      '-Prompt', 'ERROR line 42: null reference',
      '-Router', 'direct',
      '-Json'
    ], { encoding: 'utf8', env: mock.env, timeout: 15000 });
    assert.equal(psCompressDefault.status, 0, psCompressDefault.stderr);

    const psCompressCustom = spawnSync('pwsh', [
      '-NoProfile', '-File', PS1_WRAPPER,
      '-Task', 'compress',
      '-Prompt', 'ERROR line 99: timeout',
      '-MaxTokens', '512',
      '-Router', 'direct',
      '-Json'
    ], { encoding: 'utf8', env: mock.env, timeout: 15000 });
    assert.equal(psCompressCustom.status, 0, psCompressCustom.stderr);

    const compressTraces = mock.readTrace().filter(t => t.model === 'openai/gpt-oss-120b').map(t => t.maxTokens);
    assert.ok(compressTraces.includes(1024), `Expected compress default 1024 in ${compressTraces}`);
    assert.ok(compressTraces.includes(512), `Expected compress explicit 512 in ${compressTraces}`);

    const psResearch = spawnSync('pwsh', [
      '-NoProfile', '-File', PS1_WRAPPER,
      '-Task', 'research',
      '-Query', 'How does subagent work?',
      '-Router', 'direct',
      '-Json'
    ], { encoding: 'utf8', env: mock.env, timeout: 15000 });
    assert.equal(psResearch.status, 0, psResearch.stderr);

    const psReview = spawnSync('pwsh', [
      '-NoProfile', '-File', PS1_WRAPPER,
      '-Task', 'review',
      '-Prompt', 'function add(a, b) { return a + b; }',
      '-Router', 'direct',
      '-Json'
    ], { encoding: 'utf8', env: mock.env, timeout: 15000 });
    assert.equal(psReview.status, 0, psReview.stderr);

    // 3. Notion write confirmation gate & Mode/Confirm/Tool/ToolArgs forwarding via PowerShell
    const psNotionDry = spawnSync('pwsh', [
      '-NoProfile', '-File', PS1_WRAPPER,
      '-Task', 'notion',
      '-Mode', 'write',
      '-Query', 'Update status'
    ], { encoding: 'utf8', env: { ...mock.env, NOTION_TOKEN: 'dummy-notion-token' }, timeout: 15000 });
    assert.equal(psNotionDry.status, 0, psNotionDry.stderr);
    assert.ok(psNotionDry.stdout.includes('STRICT CONFIRMATION REQUIRED'));

    // Invalid --tool-args JSON forwarded via -Confirm -Tool -ToolArgs propagates exit 1
    const psNotionBadToolArgs = spawnSync('pwsh', [
      '-NoProfile', '-File', PS1_WRAPPER,
      '-Task', 'notion',
      '-Mode', 'write',
      '-Confirm',
      '-Tool', 'notion-update-page',
      '-ToolArgs', '{bad-json'
    ], { encoding: 'utf8', env: { ...mock.env, NOTION_TOKEN: 'dummy-notion-token' }, timeout: 15000 });
    assert.equal(psNotionBadToolArgs.status, 1);
    assert.ok(psNotionBadToolArgs.stderr.includes('Invalid --tool-args JSON'));
  } finally {
    mock.cleanup();
  }
});

test('E2E Node CLI & PowerShell: non-interactive approval_required (exit 2), relay (exit 0), replay/denial (exit 3)', () => {
  const mock = makeTempEnv([
    ...defaultCatalogRules({ onlyLowQuality: true }),
    {
      urlIncludes: 'openrouter.ai/api/v1/chat/completions',
      status: 200,
      body: { choices: [{ message: { content: 'approved-execution-ok' } }] }
    }
  ]);

  try {
    // 1. Initial call hits quality gate -> exit 2, 0 completion calls
    const step1 = spawnSync('pwsh', [
      '-NoProfile', '-File', PS1_WRAPPER,
      '-Task', 'ask',
      '-Provider', 'openrouter',
      '-Prompt', 'Analyze edge case',
      '-MinQuality', '90',
      '-NonInteractive',
      '-Json'
    ], { encoding: 'utf8', env: mock.env, timeout: 15000 });

    assert.equal(step1.status, 2, `Expected exit 2, got ${step1.status}: ${step1.stderr}`);
    const reqJson = JSON.parse(step1.stdout);
    assert.equal(reqJson.status, 'approval_required');
    assert.equal(reqJson.proposed_model.model, 'google/gemma-4-26b-a4b-it:free');
    assert.ok(mock.readTrace().every(t => !t.url.includes('/chat/completions')));

    const ref = reqJson.approval_token_or_reference;

    // 2. Explicit denial via PowerShell -> exit 3, still 0 completion calls
    const deniedRun = spawnSync('pwsh', [
      '-NoProfile', '-File', PS1_WRAPPER,
      '-Task', 'ask',
      '-Provider', 'openrouter',
      '-Prompt', 'Analyze edge case',
      '-MinQuality', '90',
      '-DenyApproval',
      '-Json'
    ], { encoding: 'utf8', env: mock.env, timeout: 15000 });
    assert.equal(deniedRun.status, 3);
    assert.equal(JSON.parse(deniedRun.stdout).status, 'approval_denied');
    assert.ok(mock.readTrace().every(t => !t.url.includes('/chat/completions')));

    // 3. Explicit single-invocation approval relay -> exit 0
    const approvedRun = spawnSync('pwsh', [
      '-NoProfile', '-File', PS1_WRAPPER,
      '-Task', 'ask',
      '-Provider', 'openrouter',
      '-Prompt', 'Analyze edge case',
      '-MinQuality', '90',
      '-ApprovalRef', ref,
      '-ApproveModel', 'openrouter:google/gemma-4-26b-a4b-it:free',
      '-Json'
    ], { encoding: 'utf8', env: mock.env, timeout: 15000 });

    assert.equal(approvedRun.status, 0, approvedRun.stderr);
    const okJson = JSON.parse(approvedRun.stdout);
    assert.equal(okJson.status, 'succeeded');
    assert.equal(okJson.model, 'google/gemma-4-26b-a4b-it:free');
    assert.equal(okJson.output, 'approved-execution-ok');

    // 4. Replay with same ref -> exit 3
    const replayRun = spawnSync('node', [
      SUBAGENT_JS,
      '--task', 'ask',
      '--provider', 'openrouter',
      '--prompt', 'Analyze edge case',
      '--min-quality', '90',
      '--approval-ref', ref,
      '--approve-model', 'openrouter:google/gemma-4-26b-a4b-it:free',
      '--json'
    ], { encoding: 'utf8', env: mock.env, timeout: 10000 });
    assert.equal(replayRun.status, 3);
    assert.equal(JSON.parse(replayRun.stdout).status, 'approval_denied');
  } finally {
    mock.cleanup();
  }
});

test('E2E Node CLI & PowerShell: aggregate failure exit 1 and interactive TTY approval simulation', async () => {
  // 1. Aggregate failure exits 1 with clear failure summary
  const failMock = makeTempEnv([
    ...defaultCatalogRules(),
    { urlIncludes: 'api.groq.com/openai/v1/chat/completions', status: 500, body: { error: { message: 'groq 500' } } },
    { urlIncludes: 'generativelanguage.googleapis.com/v1beta/models/', status: 503, body: { error: { message: 'gemini 503' } } },
    { urlIncludes: 'openrouter.ai/api/v1/chat/completions', status: 502, body: { error: { message: 'or 502' } } },
    { urlIncludes: 'api.mistral.ai/v1/chat/completions', status: 500, body: { error: { message: 'mistral 500' } } }
  ]);

  try {
    const psErr = spawnSync('pwsh', [
      '-NoProfile', '-File', PS1_WRAPPER,
      '-Task', 'ask',
      '-Prompt', 'Trigger aggregate failure',
      '-Router', 'direct',
      '-MaxRetries', '0',
      '-Json'
    ], { encoding: 'utf8', env: failMock.env, timeout: 15000 });

    assert.equal(psErr.status, 1);
    const errJson = JSON.parse(psErr.stdout);
    assert.equal(errJson.status, 'error');
    assert.ok(errJson.error.includes('All 4 eligible zero-cost candidates failed'));
  } finally {
    failMock.cleanup();
  }

  // 2. Interactive TTY approval simulation via pseudo-TTY streams
  const fakeStdin = new PassThrough();
  const fakeStdout = new PassThrough();
  fakeStdin.isTTY = true;
  fakeStdout.isTTY = true;

  const origStdinDesc = Object.getOwnPropertyDescriptor(process, 'stdin');
  const origStdoutDesc = Object.getOwnPropertyDescriptor(process, 'stdout');
  Object.defineProperty(process, 'stdin', { value: fakeStdin, configurable: true });
  Object.defineProperty(process, 'stdout', { value: fakeStdout, configurable: true });

  try {
    const approvalPromise = subagent.handleQualityFloorApproval({
      belowThresholdCandidates: [
        { provider: 'openrouter', id: 'google/gemma-4-26b-a4b-it:free', qualityScore: 76, qualitySource: 'fallback' }
      ],
      task: 'ask',
      prompt: 'hi',
      systemPrompt: 'sys',
      minQuality: 90,
      options: {}
    });
    setImmediate(() => fakeStdin.write('y\n'));
    const approved = await approvalPromise;
    assert.equal(approved.approved, true);
    assert.equal(approved.candidate.id, 'google/gemma-4-26b-a4b-it:free');
  } finally {
    if (origStdinDesc) Object.defineProperty(process, 'stdin', origStdinDesc);
    if (origStdoutDesc) Object.defineProperty(process, 'stdout', origStdoutDesc);
  }
});
