const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const subagent = require('../scripts/subagent.js');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-int-'));
}

function makeRes({ status = 200, headers = {}, body = {} }) {
  const h = new Headers(headers);
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `HTTP ${status}`,
    headers: h,
    async json() { return JSON.parse(text); },
    async text() { return text; }
  };
}

function realisticOpenRouterCatalog() {
  return {
    data: [
      {
        id: 'google/lyria-4',
        name: 'Google Lyria 4',
        created: 1797376078,
        context_length: 1048576,
        pricing: { prompt: '0', completion: '0', audio: '0.10' },
        architecture: { input_modalities: ['text'], output_modalities: ['audio'], modality: 'text->audio' },
        description: 'Music generation model'
      },
      {
        id: 'scaledown/toolcall-fast:free',
        name: 'ScaleDown Toolcall Fast',
        created: 1797356898,
        context_length: 100000,
        pricing: { prompt: '0', completion: '0' },
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        description: 'Constrained Decoding Model (CDM) constrained to the tools you supply'
      },
      {
        id: '~recursive/flint-latest:free',
        name: 'Flint Latest',
        created: 1796252847,
        context_length: 262144,
        pricing: { prompt: '0', completion: '0' },
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        description: 'This model always redirects to the latest model in the Flint family.'
      },
      {
        id: 'recursive/flint-v1.1:free',
        name: 'Recursive Flint 1.1',
        created: 1796248465,
        context_length: 262144,
        pricing: { prompt: '0', completion: '0' },
        reasoning: { default_enabled: true },
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        description: '2.5B active parameters out of 39.8B total, built for coding'
      },
      {
        id: 'nvidia/nemotron-3-ultra-550b-a55b:free',
        name: 'Nemotron 3 Ultra',
        created: 1780551208,
        context_length: 1000000,
        pricing: { prompt: '0', completion: '0' },
        reasoning: { default_enabled: true },
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        description: '55B active parameters out of 550B total reasoning model'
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
      },
      {
        id: 'sneaky/missing-completion:free',
        name: 'Sneaky',
        created: 1797000000,
        context_length: 256000,
        pricing: { prompt: '0' },
        architecture: { input_modalities: ['text'], output_modalities: ['text'] }
      },
      {
        id: 'openrouter/free',
        name: 'Free Models Router',
        created: 1769917427,
        context_length: 200000,
        pricing: { prompt: '0', completion: '0' },
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        description: 'openrouter/free is a router that selects free models at random'
      }
    ]
  };
}

test('Integration: discovery across all active providers respects capabilities, strict pricing, and disables OmniRoute', async () => {
  const tmpDir = makeTempDir();
  const seenUrls = [];
  const keys = {
    openrouter: 'or-test-key',
    groq: 'groq-test-key',
    mistral: 'mistral-test-key',
    gemini: 'gemini-test-key'
  };

  const fetchImpl = async (url) => {
    const u = String(url);
    seenUrls.push(u);
    if (u.includes('openrouter.ai/api/v1/models')) {
      return makeRes({ body: realisticOpenRouterCatalog() });
    }
    if (u.includes('api.groq.com/openai/v1/models')) {
      return makeRes({
        body: {
          data: [
            {
              id: 'openai/gpt-oss-120b',
              active: true,
              context_window: 131072,
              quality_score: 97,
              pricing: { prompt: '0.00000033', completion: '0.00000071' }
            },
            {
              id: 'qwen/qwen3.8-27b',
              active: true,
              context_window: 131072,
              quality_score: 88,
              pricing: { prompt: '0.0000008', completion: '0.000004' }
            },
            {
              id: 'unlisted/paid-groq-model',
              active: true,
              context_window: 131072,
              pricing: { prompt: '0.000001', completion: '0.000002' }
            }
          ]
        }
      });
    }
    if (u.includes('api.mistral.ai/v1/models')) {
      return makeRes({
        body: {
          data: [
            { id: 'codestral-latest', max_context_length: 256000, capabilities: { completion_chat: true } }
          ]
        }
      });
    }
    if (u.includes('generativelanguage.googleapis.com/v1beta/models')) {
      return makeRes({
        body: {
          models: [
            { name: 'models/gemini-3.8-flash', inputTokenLimit: 1048576, supportedGenerationMethods: ['generateContent'] }
          ]
        }
      });
    }
    return makeRes({ status: 404, body: {} });
  };

  const { models, discoveryErrors } = await subagent.discoverAllModels({
    env: { SUBAGENT_CACHE_DIR: tmpDir },
    keys,
    fetchImpl
  });

  assert.equal(discoveryErrors.length, 0);
  assert.ok(!seenUrls.some(u => u.includes('20128')), 'OmniRoute must NEVER be probed');
  assert.ok(models.some(m => m.provider === 'openrouter' && m.id === 'nvidia/nemotron-3-ultra-550b-a55b:free'));
  assert.ok(!models.some(m => m.id === 'sneaky/missing-completion:free'));

  const groq120 = models.find(m => m.provider === 'groq' && m.id === 'openai/gpt-oss-120b');
  assert.equal(groq120.qualitySource, 'provider');
  assert.equal(groq120.qualityScore, 97);
  assert.equal(groq120.pricing.prompt, 0);
  assert.ok(!models.some(m => m.id === 'unlisted/paid-groq-model'), 'Unlisted Groq models with non-zero pricing must remain excluded');

  // Explicit --provider omniroute rejects cleanly
  await assert.rejects(
    () => subagent.dispatchToSubagent('hi', 'sys', 'fast', '', 4096, 'omniroute', { env: { SUBAGENT_CACHE_DIR: tmpDir }, keys, fetchImpl }),
    /OmniRoute provider is disabled/
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Integration: selection and task routing for ask, research, code, and review', async () => {
  const tmpDir = makeTempDir();
  const keys = {
    openrouter: 'or-k',
    groq: 'gr-k',
    mistral: 'mi-k',
    gemini: 'ge-k'
  };
  const called = [];

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const body = init.body ? JSON.parse(init.body) : {};
    if (u.includes('openrouter.ai/api/v1/models')) return makeRes({ body: realisticOpenRouterCatalog() });
    if (u.includes('api.groq.com/openai/v1/models')) return makeRes({ body: { data: [{ id: 'openai/gpt-oss-120b', context_window: 131072 }] } });
    if (u.includes('api.mistral.ai/v1/models')) return makeRes({ body: { data: [{ id: 'codestral-latest', capabilities: { completion_chat: true } }] } });
    if (u.includes('generativelanguage.googleapis.com/v1beta/models')) return makeRes({ body: { models: [{ name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] }] } });

    if (u.includes('api.mistral.ai/v1/chat/completions')) {
      called.push({ provider: 'mistral', model: body.model });
      return makeRes({ body: { choices: [{ message: { content: 'mistral-code-ok' } }] } });
    }
    if (u.includes('openrouter.ai/api/v1/chat/completions')) {
      called.push({ provider: 'openrouter', model: body.model });
      return makeRes({ body: { choices: [{ message: { content: 'openrouter-review-ok' } }] } });
    }
    if (u.includes('api.groq.com/openai/v1/chat/completions')) {
      called.push({ provider: 'groq', model: body.model });
      return makeRes({ body: { choices: [{ message: { content: 'groq-ask-ok' } }] } });
    }
    return makeRes({ status: 404, body: {} });
  };

  const env = { SUBAGENT_CACHE_DIR: tmpDir };
  const baseOpts = { env, keys, fetchImpl, router: 'direct' };

  const codeRes = await subagent.dispatchToSubagent('write code', 'sys', 'code', '', 4096, '', { ...baseOpts, task: 'code' });
  assert.equal(codeRes.providerKey, 'mistral');
  assert.equal(codeRes.model, 'codestral-latest');

  const reviewRes = await subagent.dispatchToSubagent('review diff', 'sys', 'review', '', 4096, '', { ...baseOpts, task: 'review' });
  assert.equal(reviewRes.providerKey, 'openrouter');
  assert.equal(reviewRes.model, 'nvidia/nemotron-3-ultra-550b-a55b:free');

  const askRes = await subagent.dispatchToSubagent('quick question', 'sys', 'fast', '', 4096, '', { ...baseOpts, task: 'ask' });
  assert.equal(askRes.providerKey, 'groq');
  assert.equal(askRes.model, 'openai/gpt-oss-120b');

  const researchRes = await subagent.dispatchToSubagent('survey files', 'sys', 'fast', '', 4096, '', { ...baseOpts, task: 'research' });
  assert.equal(researchRes.providerKey, 'groq');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Integration: transient 429 retry with Retry-After succeeds, and exhausted 502 cascades without duplicates', async () => {
  const tmpDir = makeTempDir();
  const keys = { openrouter: 'or-k', groq: 'gr-k', mistral: '', gemini: '' };
  const sleeps = [];
  let groqCalls = 0;
  let orCalls = 0;

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('openrouter.ai/api/v1/models')) return makeRes({ body: realisticOpenRouterCatalog() });
    if (u.includes('api.groq.com/openai/v1/models')) return makeRes({ body: { data: [{ id: 'openai/gpt-oss-120b', context_window: 131072 }] } });

    if (u.includes('api.groq.com/openai/v1/chat/completions')) {
      groqCalls++;
      if (groqCalls === 1) {
        return makeRes({ status: 429, headers: { 'retry-after': '1' }, body: { error: { message: 'rate limit' } } });
      }
      return makeRes({ status: 502, body: { error: { message: 'bad gateway' } } });
    }
    if (u.includes('openrouter.ai/api/v1/chat/completions')) {
      const body = JSON.parse(init.body);
      orCalls++;
      if (orCalls === 1) {
        return makeRes({ status: 503, body: { error: { message: 'temporarily unavailable' } } });
      }
      return makeRes({ body: { choices: [{ message: { content: `recovered via ${body.model}` } }], usage: { total_tokens: 42 } } });
    }
    return makeRes({ status: 404, body: {} });
  };

  const res = await subagent.dispatchToSubagent('hello', 'sys', 'fast', '', 4096, '', {
    env: { SUBAGENT_CACHE_DIR: tmpDir },
    keys,
    fetchImpl,
    router: 'direct',
    maxRetries: 1,
    baseDelayMs: 100,
    maxDelayMs: 500,
    retryAfterCapMs: 2000,
    random: () => 0.5,
    sleep: async (ms) => { sleeps.push(ms); }
  });

  assert.equal(res.status, 'succeeded');
  assert.equal(res.providerKey, 'openrouter');
  assert.equal(res.cascaded, true);
  assert.equal(groqCalls, 2); // 1 initial + 1 retry
  assert.equal(orCalls, 2); // 1 initial 503 + 1 retry 200
  assert.ok(sleeps[0] >= 1000, `Expected Retry-After >= 1000ms, got ${sleeps[0]}`);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Integration: exhaustion of all eligible candidates returns aggregate error without leaking API keys', async () => {
  const tmpDir = makeTempDir();
  const secretKey = ['sk', 'TestRedactionSecret1234567890abcdef'].join('-');
  const keys = { openrouter: '', groq: secretKey, mistral: '', gemini: ['AIza', 'TestDummyGeminiKey1234567890123456'].join('') };

  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('api.groq.com/openai/v1/models')) return makeRes({ body: { data: [{ id: 'openai/gpt-oss-120b' }] } });
    if (u.includes('generativelanguage.googleapis.com/v1beta/models')) return makeRes({ body: { models: [{ name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] }] } });
    if (u.includes('api.groq.com/openai/v1/chat/completions')) {
      return makeRes({ status: 401, body: { error: { message: `Invalid auth Bearer ${secretKey}` } } });
    }
    if (u.includes('generativelanguage.googleapis.com')) {
      return makeRes({ status: 500, body: { error: { message: 'Internal error' } } });
    }
    return makeRes({ status: 404, body: {} });
  };

  await assert.rejects(
    () => subagent.dispatchToSubagent('hello', 'sys', 'fast', '', 4096, '', {
      env: { SUBAGENT_CACHE_DIR: tmpDir },
      keys,
      fetchImpl,
      router: 'direct',
      maxRetries: 1,
      baseDelayMs: 1,
      sleep: async () => {}
    }),
    err => {
      assert.ok(err.message.includes('All 2 eligible zero-cost candidates failed'));
      assert.ok(err.message.includes('groq:openai/gpt-oss-120b'));
      assert.ok(err.message.includes('gemini:gemini-3.8-flash'));
      assert.ok(!err.message.includes(secretKey), 'Secret key MUST be redacted');
      assert.equal(err.attempts.length, 2);
      assert.equal(err.attempts[0].retried, false); // 401 auth error must NOT be retried!
      assert.equal(err.attempts[1].retried, true);  // 500 server error WAS retried!
      return true;
    }
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Integration: no qualifying model triggers approval, prevents unapproved calls, and executes only approved model once', async () => {
  const tmpDir = makeTempDir();
  const keys = { openrouter: 'or-k', groq: '', mistral: '', gemini: '' };
  const completionCalls = [];

  const onlyLowCatalog = {
    data: [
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
        name: 'Free Models Router',
        created: 1769917427,
        context_length: 200000,
        pricing: { prompt: '0', completion: '0' },
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        description: 'openrouter/free is a router'
      }
    ]
  };

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('openrouter.ai/api/v1/models')) return makeRes({ body: onlyLowCatalog });
    if (u.includes('openrouter.ai/api/v1/chat/completions')) {
      const body = JSON.parse(init.body);
      completionCalls.push(body.model);
      return makeRes({ body: { choices: [{ message: { content: `approved-call:${body.model}` } }] } });
    }
    return makeRes({ status: 404, body: {} });
  };

  const env = { SUBAGENT_CACHE_DIR: tmpDir };

  // 1. Rejection via interactive prompt makes 0 completion calls
  const rejected = await subagent.dispatchToSubagent('hello', 'sys', 'fast', '', 4096, '', {
    env, keys, fetchImpl,
    promptApprovalFn: async () => ({ status: 'denied' })
  });
  assert.equal(rejected.status, 'approval_denied');
  assert.equal(completionCalls.length, 0);

  // 2. Non-interactive returns approval_required and makes 0 completion calls
  const required = await subagent.dispatchToSubagent('hello', 'sys', 'fast', '', 4096, '', {
    env, keys, fetchImpl, nonInteractive: true
  });
  assert.equal(required.status, 'approval_required');
  assert.equal(required.proposed_model.model, 'google/gemma-4-26b-a4b-it:free');
  assert.equal(completionCalls.length, 0);

  // 3. Approval relay for openrouter/free (valid last option!) succeeds for that invocation only
  const approvedLastOption = await subagent.dispatchToSubagent('hello', 'sys', 'fast', '', 4096, '', {
    env, keys, fetchImpl, nonInteractive: true,
    approvalRef: required.approval_token_or_reference,
    approveModel: 'openrouter:openrouter/free'
  });
  assert.equal(approvedLastOption.status, 'succeeded');
  assert.equal(approvedLastOption.model, 'openrouter/free');
  assert.deepEqual(completionCalls, ['openrouter/free']);

  // 4. Reusing same approvalRef fails closed
  const replay = await subagent.dispatchToSubagent('hello', 'sys', 'fast', '', 4096, '', {
    env, keys, fetchImpl, nonInteractive: true,
    approvalRef: required.approval_token_or_reference,
    approveModel: 'openrouter:openrouter/free'
  });
  assert.equal(replay.status, 'approval_denied');
  assert.deepEqual(completionCalls, ['openrouter/free']);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Integration: real HTTP server socket stall triggers AbortSignal.timeout propagation', async () => {
  const server = http.createServer((_req, _res) => {
    // Intentionally hang without responding
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    await assert.rejects(
      () => subagent.fetchWithTimeout(`http://127.0.0.1:${port}/hang`, {}, 100),
      err => {
        assert.equal(err.category, 'timeout');
        assert.equal(err.transient, true);
        return true;
      }
    );
  } finally {
    server.close();
  }
});
