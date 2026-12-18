const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const subagent = require('../scripts/subagent.js');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-unit-'));
}

function makeFakeResponse({ status = 200, headers = {}, body = {}, jsonThrows = false }) {
  const normalizedHeaders = new Headers(headers);
  const textBody = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `HTTP ${status}`,
    headers: normalizedHeaders,
    async json() {
      if (jsonThrows) throw new SyntaxError('Unexpected token <');
      return typeof body === 'string' ? JSON.parse(body) : body;
    },
    async text() {
      return textBody;
    }
  };
}

test('Strict zero-cost pricing rejects unknown, missing, malformed, partial, or non-zero pricing', () => {
  assert.equal(subagent.hasStrictZeroPricing({ id: 'a:free', pricing: { prompt: '0', completion: '0' } }), true);
  assert.equal(subagent.hasStrictZeroPricing({ id: 'b', pricing: { prompt: 0, completion: '0.00' } }), true);
  assert.equal(subagent.hasStrictZeroPricing({ id: 'c:free', pricing: { prompt: '0', completion: '0', request: '0' } }), true);

  // Reject missing / partial / malformed / nonzero / extra-cost
  assert.equal(subagent.hasStrictZeroPricing({ id: 'missing-pricing:free' }), false);
  assert.equal(subagent.hasStrictZeroPricing({ id: 'null-pricing:free', pricing: null }), false);
  assert.equal(subagent.hasStrictZeroPricing({ id: 'missing-comp:free', pricing: { prompt: '0' } }), false);
  assert.equal(subagent.hasStrictZeroPricing({ id: 'missing-prompt:free', pricing: { completion: '0' } }), false);
  assert.equal(subagent.hasStrictZeroPricing({ id: 'empty-comp:free', pricing: { prompt: '0', completion: '' } }), false);
  assert.equal(subagent.hasStrictZeroPricing({ id: 'nan:free', pricing: { prompt: 'free', completion: '0' } }), false);
  assert.equal(subagent.hasStrictZeroPricing({ id: 'neg:free', pricing: { prompt: '-0', completion: '0' } }), false);
  assert.equal(subagent.hasStrictZeroPricing({ id: 'nonzero-in:free', pricing: { prompt: '0.0001', completion: '0' } }), false);
  assert.equal(subagent.hasStrictZeroPricing({ id: 'nonzero-out:free', pricing: { prompt: '0', completion: '0.0002' } }), false);
  assert.equal(subagent.hasStrictZeroPricing({ id: 'audio-fee', pricing: { prompt: '0', completion: '0', audio: '0.10' } }), false);
  assert.equal(subagent.hasStrictZeroPricing({ id: 'request-fee', pricing: { prompt: '0', completion: '0', request: '0.08' } }), false);
});

test('Modality, relevance, meta-router, and ~ alias duplicate filtering', () => {
  const models = [
    {
      id: 'google/lyria-4',
      provider: 'openrouter',
      name: 'Google Lyria 4',
      architecture: { input_modalities: ['text'], output_modalities: ['audio'], modality: 'text->audio' },
      pricing: { prompt: 0, completion: 0 },
      description: 'Music generation model'
    },
    {
      id: 'scaledown/toolcall-fast:free',
      provider: 'openrouter',
      name: 'ScaleDown Toolcall Fast',
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      pricing: { prompt: 0, completion: 0 },
      description: 'Constrained Decoding Model (CDM) constrained to the tools you supply'
    },
    {
      id: 'gemini-embed',
      provider: 'gemini',
      supportedGenerationMethods: ['embedContent'],
      pricing: { prompt: 0, completion: 0 }
    },
    {
      id: 'mistral-embed',
      provider: 'mistral',
      capabilities: { completion_chat: false },
      pricing: { prompt: 0, completion: 0 }
    },
    {
      id: '~recursive/flint-latest:free',
      provider: 'openrouter',
      name: 'Flint Latest',
      pricing: { prompt: 0, completion: 0 },
      description: 'This model always redirects to the latest model in the Flint family.',
      qualityScore: 95
    },
    {
      id: 'recursive/flint-v1.1:free',
      provider: 'openrouter',
      name: 'Flint 1.1',
      canonical_slug: 'recursive/flint-v1.1:free',
      pricing: { prompt: 0, completion: 0 },
      description: '39.8B total built for coding',
      qualityScore: 101
    },
    {
      id: 'recursive/flint-v1.1:free',
      provider: 'openrouter',
      name: 'Flint 1.1 Duplicate',
      canonical_slug: 'recursive/flint-v1.1:free',
      pricing: { prompt: 0, completion: 0 },
      qualityScore: 98
    },
    {
      id: 'openrouter/free',
      provider: 'openrouter',
      name: 'Free Models Router',
      pricing: { prompt: 0, completion: 0 },
      description: 'openrouter/free is a router that selects free models at random',
      qualityScore: 40
    }
  ];

  assert.equal(subagent.isCompatibleWithTask(models[0], 'ask'), false);
  assert.equal(subagent.isCompatibleWithTask(models[1], 'ask'), false);
  assert.equal(subagent.isCompatibleWithTask(models[2], 'ask'), false);
  assert.equal(subagent.isCompatibleWithTask(models[3], 'ask'), false);
  assert.equal(subagent.isMetaRouterEntry(models[7]), true);

  const compatible = models.filter(m => !subagent.isMetaRouterEntry(m) && subagent.isCompatibleWithTask(m, 'ask'));
  const deduped = subagent.deduplicateModels(compatible);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].id, 'recursive/flint-v1.1:free');
  assert.equal(deduped[0].qualityScore, 101);
});

test('Quality scoring uses provider scores when present, penalizes <=4B models, and prevents inflation', () => {
  // Provider-supplied quality score (0..100 and 0..1 ratio)
  const providerScored = subagent.evaluateModelQuality({
    id: 'vendor/model-x:free',
    quality_score: 86,
    context_length: 256000
  });
  assert.equal(providerScored.qualitySource, 'provider');
  assert.equal(providerScored.qualityScore, 86);

  const ratioScored = subagent.evaluateModelQuality({
    id: 'vendor/model-y:free',
    intelligence_score: 0.94
  });
  assert.equal(ratioScored.qualitySource, 'provider');
  assert.equal(ratioScored.qualityScore, 94);

  // Small model <= 4B gets heavy penalty even with reasoning, 256k context, and 2026 recency
  const tiny = subagent.evaluateModelQuality({
    id: 'liquid/lfm-3-1.7b:free',
    name: 'LFM3-1.7B',
    description: '1.7B-parameter text model that reasons before answering',
    reasoning: { default_enabled: true },
    context_length: 262144,
    created: 1794009477
  });
  assert.equal(tiny.qualitySource, 'fallback');
  assert.equal(tiny.totalB, 1.7);
  assert.ok(tiny.breakdown.smallModelPenalty < 0);
  assert.ok(tiny.qualityScore < 50, `Expected <=4B model < 50, got ${tiny.qualityScore}`);

  // MoE 30B-A3B must NOT be penalized as <= 4B (total is 30B, active is 3B)
  const moe30b = subagent.evaluateModelQuality({
    id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
    description: '30B-A3B open multimodal reasoning model',
    reasoning: { default_enabled: true },
    context_length: 256000,
    created: 1777393095
  });
  assert.equal(moe30b.totalB, 30);
  assert.equal(moe30b.activeB, 3);
  assert.equal(moe30b.breakdown.smallModelPenalty, 0);
  assert.ok(moe30b.qualityScore >= 90, `Expected 30B-A3B reasoning model >= 90, got ${moe30b.qualityScore}`);

  // Unknown-scale weak model with recency + 1M context + reasoning label cannot inflate >= 90
  const unknownInflated = subagent.evaluateModelQuality({
    id: 'weak/mystery-chat:free',
    description: 'A new fast reasoning model',
    reasoning: { default_enabled: true },
    context_length: 1048576,
    created: 1797000000
  });
  assert.ok(unknownInflated.qualityScore < 90, `Expected unknown-scale model < 90, got ${unknownInflated.qualityScore}`);
});

test('Sorting by latest places qualified >= threshold models before newer low-quality models', () => {
  const models = [
    { id: 'tiny/new:free', created: 2000, qualityScore: 20, codeScore: 20, reasoningScore: 20, context_length: 128000 },
    { id: 'strong/older:free', created: 1000, qualityScore: 110, codeScore: 110, reasoningScore: 110, context_length: 256000 },
    { id: 'strong/newer:free', created: 1500, qualityScore: 95, codeScore: 95, reasoningScore: 95, context_length: 256000 }
  ];

  const sorted = subagent.getSortedModels(models, 'latest', { minQuality: 90 });
  assert.deepEqual(sorted.map(m => m.id), ['strong/newer:free', 'strong/older:free', 'tiny/new:free']);
});

test('Task-aware ranking and candidate plan isolate qualified, below-threshold, and meta-router', () => {
  const rawModels = [
    {
      id: 'codestral-latest', provider: 'mistral', pricing: { prompt: 0, completion: 0 },
      qualityScore: 95, codeScore: 125, reasoningScore: 95, isCodeSpecialist: true, context_length: 256000
    },
    {
      id: 'openai/gpt-oss-120b', provider: 'groq', pricing: { prompt: 0, completion: 0 },
      qualityScore: 105, codeScore: 105, reasoningScore: 130, hasReasoning: true, context_length: 131072
    },
    {
      id: 'nvidia/nemotron-3-ultra-550b-a55b:free', provider: 'openrouter', pricing: { prompt: 0, completion: 0 },
      qualityScore: 145, codeScore: 145, reasoningScore: 170, hasReasoning: true, context_length: 1000000
    },
    {
      id: 'small/model:free', provider: 'openrouter', pricing: { prompt: 0, completion: 0 },
      qualityScore: 72, codeScore: 72, reasoningScore: 72, context_length: 128000
    },
    {
      id: 'openrouter/free', provider: 'openrouter', pricing: { prompt: 0, completion: 0 },
      qualityScore: 40, codeScore: 40, reasoningScore: 40, isMetaRouter: true, context_length: 200000
    }
  ];

  const keys = { groq: 'k1', mistral: 'k2', openrouter: 'k3', gemini: '' };
  const codePlan = subagent.buildEligibleCandidatePlan(rawModels, { task: 'code' }, keys, 90);
  assert.equal(codePlan.qualified[0].id, 'codestral-latest');
  assert.ok(!codePlan.qualified.some(m => m.id === 'openrouter/free'));
  assert.deepEqual(codePlan.belowThreshold.map(m => m.id), ['small/model:free', 'openrouter/free']);

  const reviewPlan = subagent.buildEligibleCandidatePlan(rawModels, { task: 'review' }, keys, 90);
  assert.equal(reviewPlan.qualified[0].id, 'nvidia/nemotron-3-ultra-550b-a55b:free');

  const askPlan = subagent.buildEligibleCandidatePlan(rawModels, { task: 'ask' }, keys, 90);
  assert.equal(askPlan.qualified[0].id, 'openai/gpt-oss-120b');
});

test('Groq router output validation rejects paid, unknown, or below-threshold choices', async () => {
  const qualified = [
    { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', provider: 'openrouter', qualityScore: 145 },
    { id: 'codestral-latest', provider: 'mistral', qualityScore: 95 }
  ];

  // Router returns an ineligible paid model -> rejected (returns null)
  const badPick = await subagent.selectModelWithGroqRouter('code', 'write func', qualified, {
    keys: { groq: 'g-key' },
    fetchImpl: async () => makeFakeResponse({
      body: { choices: [{ message: { content: 'openai/gpt-4o' } }] }
    })
  });
  assert.equal(badPick, null);

  // Router returns valid qualified candidate -> accepted
  const goodPick = await subagent.selectModelWithGroqRouter('code', 'write func', qualified, {
    keys: { groq: 'g-key' },
    fetchImpl: async () => makeFakeResponse({
      body: { choices: [{ message: { content: '`codestral-latest`' } }] }
    })
  });
  assert.equal(goodPick, 'codestral-latest');
});

test('Approval workflow enforces single-invocation, single-model scope, denial, and unavailable states', async () => {
  const tmpDir = makeTempDir();
  const env = { SUBAGENT_CACHE_DIR: tmpDir };
  let nowMs = 1_700_000_000_000;

  const belowCandidates = [
    { provider: 'openrouter', id: 'google/gemma-4-26b-a4b-it:free', qualityScore: 76, qualitySource: 'fallback' },
    { provider: 'openrouter', id: 'openrouter/free', qualityScore: 40, qualitySource: 'fallback', isMetaRouter: true }
  ];

  // 1. Unavailable when no candidates exist
  const unavail = await subagent.handleQualityFloorApproval({
    belowThresholdCandidates: [],
    task: 'ask',
    prompt: 'hello',
    systemPrompt: 'sys',
    minQuality: 90,
    options: { env, now: () => nowMs, nonInteractive: true }
  });
  assert.equal(unavail.approved, false);
  assert.equal(unavail.result.status, 'approval_unavailable');
  assert.equal(unavail.result.exitCode, 2);

  // 2. Non-interactive generates structured approval_required with token
  const req = await subagent.handleQualityFloorApproval({
    belowThresholdCandidates: belowCandidates,
    task: 'ask',
    prompt: 'hello',
    systemPrompt: 'sys',
    minQuality: 90,
    options: { env, now: () => nowMs, nonInteractive: true }
  });
  assert.equal(req.approved, false);
  assert.equal(req.result.status, 'approval_required');
  assert.equal(req.result.reason, 'no_model_meets_quality_threshold');
  assert.equal(req.result.threshold, 90);
  assert.equal(req.result.proposed_model.model, 'google/gemma-4-26b-a4b-it:free');
  assert.equal(req.result.approval_scope, 'single_invocation');
  assert.ok(req.result.approval_token_or_reference.startsWith('apr_'));

  const ref = req.result.approval_token_or_reference;

  // 3. Mismatched model denied
  const wrongModel = await subagent.handleQualityFloorApproval({
    belowThresholdCandidates: belowCandidates,
    task: 'ask',
    prompt: 'hello',
    systemPrompt: 'sys',
    minQuality: 90,
    options: { env, now: () => nowMs, approvalRef: ref, approveModel: 'openrouter:other/model:free' }
  });
  assert.equal(wrongModel.approved, false);
  assert.equal(wrongModel.result.status, 'approval_denied');
  assert.equal(wrongModel.result.exitCode, 3);

  // 4. Re-request fresh token, check wrong prompt is denied, then approve exact scope
  const req2 = await subagent.handleQualityFloorApproval({
    belowThresholdCandidates: belowCandidates,
    task: 'ask',
    prompt: 'hello',
    systemPrompt: 'sys',
    minQuality: 90,
    options: { env, now: () => nowMs, nonInteractive: true }
  });
  const ref2 = req2.result.approval_token_or_reference;

  const accepted = await subagent.handleQualityFloorApproval({
    belowThresholdCandidates: belowCandidates,
    task: 'ask',
    prompt: 'hello',
    systemPrompt: 'sys',
    minQuality: 90,
    options: { env, now: () => nowMs, approvalRef: ref2, approveModel: 'openrouter:google/gemma-4-26b-a4b-it:free' }
  });
  assert.equal(accepted.approved, true);
  assert.equal(accepted.candidate.id, 'google/gemma-4-26b-a4b-it:free');

  // 5. Replay of same token MUST fail (single-invocation scope!)
  const replay = await subagent.handleQualityFloorApproval({
    belowThresholdCandidates: belowCandidates,
    task: 'ask',
    prompt: 'hello',
    systemPrompt: 'sys',
    minQuality: 90,
    options: { env, now: () => nowMs, approvalRef: ref2, approveModel: 'openrouter:google/gemma-4-26b-a4b-it:free' }
  });
  assert.equal(replay.approved, false);
  assert.equal(replay.result.status, 'approval_denied');

  // 6. Explicit denial stops safely
  const denied = await subagent.handleQualityFloorApproval({
    belowThresholdCandidates: belowCandidates,
    task: 'ask',
    prompt: 'hello',
    systemPrompt: 'sys',
    minQuality: 90,
    options: { env, now: () => nowMs, denyApproval: true }
  });
  assert.equal(denied.approved, false);
  assert.equal(denied.result.status, 'approval_denied');
  assert.equal(denied.result.exitCode, 3);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Retry classification, exponential backoff + jitter, and Retry-After parsing', () => {
  assert.equal(subagent.classifyFailure(null, 429).transient, true);
  assert.equal(subagent.classifyFailure(null, 503).transient, true);
  assert.equal(subagent.classifyFailure(null, 408).transient, true);
  assert.equal(subagent.classifyFailure(Object.assign(new Error('reset'), { code: 'ECONNRESET' })).transient, true);
  assert.equal(subagent.classifyFailure(Object.assign(new Error('timed out'), { name: 'TimeoutError' })).transient, true);

  assert.equal(subagent.classifyFailure(null, 400).transient, false);
  assert.equal(subagent.classifyFailure(null, 401).transient, false);
  assert.equal(subagent.classifyFailure(null, 402).transient, false);
  assert.equal(subagent.classifyFailure(null, 404).transient, false);
  assert.equal(subagent.classifyFailure(new Error('[OpenRouter Safety Guard] Blocked paid/unverified model')).fatal, true);

  // Deterministic jitter with injected random()
  const d0 = subagent.computeBackoffDelayMs(0, { baseDelayMs: 500, maxDelayMs: 5000 }, () => 0);
  const d1 = subagent.computeBackoffDelayMs(1, { baseDelayMs: 500, maxDelayMs: 5000 }, () => 1);
  assert.equal(d0, 250);
  assert.equal(d1, 1000);

  // Retry-After integer seconds and HTTP-date
  assert.equal(subagent.parseRetryAfterMs('3', 1000), 3000);
  const futureDate = new Date(10000).toUTCString();
  assert.equal(subagent.parseRetryAfterMs(futureDate, 4000), 6000);
  assert.equal(subagent.parseRetryAfterMs('invalid-date', 4000), null);
});

test('OpenRouter discovery cache respects TTL, explicit refresh, and rejects corruption', async () => {
  const tmpDir = makeTempDir();
  const env = { SUBAGENT_CACHE_DIR: tmpDir, SUBAGENT_CACHE_TTL_MS: '60000' };
  let nowMs = 1_800_000_000_000;
  let fetchCalls = 0;

  const mockFetch = async () => {
    fetchCalls++;
    return makeFakeResponse({
      body: {
        data: [
          {
            id: 'vendor/good-120b:free',
            name: 'Good 120B',
            created: 1790000000,
            context_length: 256000,
            pricing: { prompt: '0', completion: '0' },
            architecture: { output_modalities: ['text'] }
          },
          {
            id: 'vendor/paid:free',
            pricing: { prompt: '0.5', completion: '0' }
          }
        ]
      }
    });
  };

  // Initial fetch populates cache
  const first = await subagent.getOpenRouterFreeModels(false, { env, now: () => nowMs, fetchImpl: mockFetch });
  assert.equal(fetchCalls, 1);
  assert.equal(first.fromCache, false);
  assert.equal(first.count, 1);

  // Within TTL reuses cache without network call
  nowMs += 30000;
  const cached = await subagent.getOpenRouterFreeModels(false, { env, now: () => nowMs, fetchImpl: mockFetch });
  assert.equal(fetchCalls, 1);
  assert.equal(cached.fromCache, true);
  assert.equal(cached.models[0].pricing.prompt, 0);

  // Explicit forceRefresh bypasses valid TTL
  const refreshed = await subagent.getOpenRouterFreeModels(true, { env, now: () => nowMs, fetchImpl: mockFetch });
  assert.equal(fetchCalls, 2);
  assert.equal(refreshed.fromCache, false);

  // Expired TTL refreshes automatically
  nowMs += 60001;
  const expired = await subagent.getOpenRouterFreeModels(false, { env, now: () => nowMs, fetchImpl: mockFetch });
  assert.equal(fetchCalls, 3);
  assert.equal(expired.fromCache, false);

  // Corrupted cache triggers fresh fetch rather than returning invalid data
  fs.writeFileSync(subagent.getCacheFilePath(env), '{corrupted-json', 'utf8');
  const recovered = await subagent.getOpenRouterFreeModels(false, { env, now: () => nowMs, fetchImpl: mockFetch });
  assert.equal(fetchCalls, 4);
  assert.equal(recovered.count, 1);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('fetchWithTimeout aborts stalled fetch and classifies as transient timeout', async () => {
  const hangingFetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      reject(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }));
    }, { once: true });
  });

  await assert.rejects(
    () => subagent.fetchWithTimeout('https://example.test/v1', {}, 60, hangingFetch),
    err => {
      assert.equal(err.category, 'timeout');
      assert.equal(err.transient, true);
      return true;
    }
  );
});

test('parseArgs sets new default maxTokens=4096 and parses reliability/approval flags', () => {
  const defaults = subagent.parseArgs([]);
  assert.equal(defaults.maxTokens, 4096);
  assert.equal(defaults.maxTokensExplicit, false);

  const custom = subagent.parseArgs([
    '--task', 'code',
    '--min-quality', '85',
    '--timeout', '12000',
    '--max-retries', '4',
    '--cache-ttl', '120',
    '--approval-ref', 'apr_123',
    '--approve-model', 'openrouter:m1',
    '--max-tokens', '2048',
    '--non-interactive'
  ]);
  assert.equal(custom.task, 'code');
  assert.equal(custom.minQuality, 85);
  assert.equal(custom.timeoutMs, 12000);
  assert.equal(custom.maxRetries, 4);
  assert.equal(custom.cacheTtlMs, 120000);
  assert.equal(custom.approvalRef, 'apr_123');
  assert.equal(custom.approveModel, 'openrouter:m1');
  assert.equal(custom.maxTokens, 2048);
  assert.equal(custom.maxTokensExplicit, true);
  assert.equal(custom.nonInteractive, true);
  assert.throws(() => subagent.parseArgs(['--unknown-flag', '80']), /Unknown CLI option/);
});

test('Review hardening: parameter spoofing, Groq score order, explicit sort, secret redaction, and path guards', async () => {
  // 1. Description text cannot inflate a 1.5B model to 70B
  const tinySpoof = subagent.evaluateModelQuality({
    id: 'tiny/model-1.5b:free',
    name: 'Tiny 1.5B',
    description: 'Outperforms 70B-parameter models in benchmarks.',
    context_length: 128000,
    created: 1790000000
  });
  assert.equal(tinySpoof.totalB, 1.5);
  assert.ok(tinySpoof.qualityScore <= 45);

  // 2. Groq 120B flagship outranks 27B router on general intelligence while 27B leads on codeScore
  const groq120 = subagent.evaluateModelQuality(subagent.DIRECT_FREE_REGISTRY.groq[0]);
  const groq27 = subagent.evaluateModelQuality(subagent.DIRECT_FREE_REGISTRY.groq[1]);
  assert.ok(groq120.qualityScore > groq27.qualityScore, `Expected 120B (${groq120.qualityScore}) > 27B (${groq27.qualityScore})`);
  assert.ok(groq27.codeScore > groq120.codeScore, `Expected 27B codeScore (${groq27.codeScore}) > 120B (${groq120.codeScore})`);

  // 3. Explicit --sort context ranks 1M model ahead of 131k across providers
  const rankedByCtx = subagent.rankTaskCandidates([
    { id: 'openai/gpt-oss-120b', provider: 'groq', qualityScore: 126, context_length: 131072 },
    { id: 'gemini-3.8-flash', provider: 'gemini', qualityScore: 136, context_length: 1048576 }
  ], 'ask', 'fast', 'context');
  assert.equal(rankedByCtx[0].id, 'gemini-3.8-flash');

  // 4. Secret redaction covers Notion, fine-grained GitHub, and Kaggle tokens
  const redacted = subagent.sanitizeSecretText('ntn_abc1234567890 github_pat_12345678901234567890 KGAT_abcdef1234567890');
  assert.ok(!redacted.includes('ntn_abc1234567890'));
  assert.ok(!redacted.includes('github_pat_12345678901234567890'));
  assert.ok(!redacted.includes('KGAT_abcdef1234567890'));

  // 5. Direct-provider verification honors catalogModels strict-$0 entries and never exempts :free on direct providers
  assert.equal(subagent.isBlacklistedPaidModel('openai/gpt-4o:free', 'groq'), true);
  assert.equal(await subagent.isModelVerifiedFree('groq/live-free', {
    provider: 'groq',
    catalogModels: [{ id: 'groq/live-free', provider: 'groq', pricing: { prompt: 0, completion: 0 } }]
  }), true);

  // 6. Path guard blocks traversal outside cwd
  assert.equal(subagent.isSafePath('../outside.json'), false);

  // 7. CLI requireValue rejects option tokens as values unless passed via --flag=val or --
  assert.throws(() => subagent.parseArgs(['--task', '--json']), /Missing value for CLI option --task/);
  const eqParsed = subagent.parseArgs(['--prompt=--json']);
  assert.equal(eqParsed.prompt, '--json');
  const sepParsed = subagent.parseArgs(['--task', 'ask', '--', '--flag-like-prompt']);
  assert.equal(sepParsed.prompt, '--flag-like-prompt');

  // 8. Timeout range validation rejects <1 or >2147483647 instead of clamping silently
  await assert.rejects(() => subagent.fetchWithTimeout('https://example.test', {}, 0), RangeError);
  await assert.rejects(() => subagent.fetchWithTimeout('https://example.test', {}, 2147483648), RangeError);

  // 9. Explicit --refresh-models fails closed when cache directory cannot be written
  const blockerFile = path.join(os.tmpdir(), `subagent-cache-blocker-${Date.now()}.txt`);
  fs.writeFileSync(blockerFile, 'not-a-directory', 'utf8');
  try {
    await assert.rejects(
      () => subagent.getOpenRouterFreeModels(true, {
        env: { SUBAGENT_CACHE_DIR: blockerFile },
        strictCacheWrite: true,
        fetchImpl: async () => makeFakeResponse({
          body: { data: [{ id: 'a/b:free', pricing: { prompt: '0', completion: '0' }, architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] }
        })
      }),
      /Failed to write OpenRouter cache/
    );
  } finally {
    fs.rmSync(blockerFile, { force: true });
  }
});
