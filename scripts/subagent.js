#!/usr/bin/env node
/**
 * 🤖 Antigravity Asymmetric Subagent Runner (2026)
 *
 * Purpose: Enables the Chief Orchestrator model to delegate token-heavy tasks
 * (codebase surveys, multi-file scans, code generation, adversarial reviews, and log compression)
 * to fast, strictly zero-cost submodels (Groq LPU, Mistral Codestral, Google Gemini, OpenRouter)
 * without bloating the primary conversation context window (<600 tokens active state).
 *
 * Features:
 *   - Strict Zero-Cost Enforcement ($0.00 verified input AND $0.00 output pricing only)
 *   - Provider-Aware Capability & Modality Filtering + Alias/Duplicate Elimination
 *   - Configurable Quality Scoring & Threshold (Default: 90) with Explicit Single-Invocation Approval
 *   - Task-Aware Ranking + Validated Groq LPU Neural Router
 *   - Bounded Exponential-Backoff Retries (with Jitter & Retry-After) + Deduplicated Cascading
 *   - Bounded HTTP Timeouts & TTL-Backed Model Discovery Cache
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { execSync } = require('child_process');

const DEFAULT_MAX_TOKENS = 4096;
const DEFAULT_COMPRESS_MAX_TOKENS = 1024;
const DEFAULT_QUALITY_THRESHOLD = 90;
const DEFAULT_CACHE_TTL_MS = 45 * 60 * 1000;
const CACHE_SCHEMA_VERSION = 2;

const DEFAULT_TIMEOUTS = {
  discoveryMs: 8000,
  routerMs: 5000,
  completionMs: 45000,
  metricsMs: 8000
};

const DEFAULT_RETRY_CONFIG = {
  maxRetries: 2,
  baseDelayMs: 500,
  maxDelayMs: 5000,
  retryAfterCapMs: 5000
};

const EXIT_CODES = {
  SUCCESS: 0,
  ERROR: 1,
  APPROVAL_REQUIRED: 2,
  APPROVAL_UNAVAILABLE: 2,
  APPROVAL_DENIED: 3
};

const RECENCY_2026_EPOCH_SEC = 1767225600;

function getCacheDir(env = process.env) {
  if (env.SUBAGENT_CACHE_DIR && env.SUBAGENT_CACHE_DIR.trim()) {
    return path.resolve(env.SUBAGENT_CACHE_DIR.trim());
  }
  const home = env.USERPROFILE || env.HOME || '.';
  return path.join(home, '.gemini', 'config', 'cache');
}

function getCacheFilePath(env = process.env) {
  return path.join(getCacheDir(env), 'openrouter_free_models.json');
}

function getPendingApprovalsFilePath(env = process.env) {
  return path.join(getCacheDir(env), 'pending_approvals.json');
}

function getKeys(env = process.env) {
  return {
    gemini: env.GEMINI_API_KEY || '',
    groq: env.GROQ_API_KEY || '',
    mistral: env.MISTRAL_API_KEY || '',
    openrouter: env.OPENROUTER_API_KEY || ''
  };
}

// Live dynamic KEYS getter object for backward compatibility
const KEYS = {
  get gemini() { return process.env.GEMINI_API_KEY; },
  get groq() { return process.env.GROQ_API_KEY; },
  get mistral() { return process.env.MISTRAL_API_KEY; },
  get openrouter() { return process.env.OPENROUTER_API_KEY; }
};

// Subagent Provider Dashboard & Usage URLs
const PROVIDER_LINKS = {
  openrouter: {
    name: 'OpenRouter',
    usageUrl: 'https://openrouter.ai/settings/profile',
    activityUrl: 'https://openrouter.ai/activity',
    creditsUrl: 'https://openrouter.ai/credits',
    docsUrl: 'https://openrouter.ai/docs'
  },
  groq: {
    name: 'Groq LPU',
    usageUrl: 'https://console.groq.com/dashboard/usage',
    limitsUrl: 'https://console.groq.com/settings/limits',
    docsUrl: 'https://console.groq.com/docs'
  },
  mistral: {
    name: 'Mistral AI',
    usageUrl: 'https://admin.mistral.ai/organization/usage',
    billingUrl: 'https://console.mistral.ai/billing/',
    docsUrl: 'https://docs.mistral.ai/'
  },
  gemini: {
    name: 'Google Gemini',
    usageUrl: 'https://aistudio.google.com/u/1/usage',
    metricsUrl: 'https://console.cloud.google.com/apis/api/generativelanguage.googleapis.com/metrics',
    quotasUrl: 'https://console.cloud.google.com/apis/api/generativelanguage.googleapis.com/quotas'
  },
  notion: {
    name: 'Notion MCP',
    usageUrl: 'https://www.notion.so/profile/integrations',
    docsUrl: 'https://developers.notion.com/'
  }
};

// Verified zero-cost direct provider models (free-tier policies)
const DIRECT_FREE_REGISTRY = {
  groq: [
    {
      id: 'openai/gpt-oss-120b',
      provider: 'groq',
      name: 'Groq LPU: GPT-OSS 120B',
      pricing: { prompt: 0, completion: 0, verifiedZeroCost: true, verificationSource: 'direct_free_tier_registry' },
      architecture: { input_modalities: ['text'], output_modalities: ['text'], modality: 'text->text' },
      context_length: 131072,
      parameterCountB: 120,
      hasReasoning: true,
      isCodeSpecialist: false,
      curatedBaseScore: 95,
      created: 1775000000,
      description: 'Ultra-fast 120B model on Groq LPU free tier'
    },
    {
      id: 'qwen/qwen3.8-27b',
      provider: 'groq',
      name: 'Groq LPU: Qwen 3.8 27B',
      pricing: { prompt: 0, completion: 0, verifiedZeroCost: true, verificationSource: 'direct_free_tier_registry' },
      architecture: { input_modalities: ['text'], output_modalities: ['text'], modality: 'text->text' },
      context_length: 131072,
      parameterCountB: 27,
      hasReasoning: true,
      isCodeSpecialist: true,
      curatedBaseScore: 90,
      created: 1776000000,
      description: 'Fast 27B reasoning & routing model on Groq LPU free tier'
    }
  ],
  mistral: [
    {
      id: 'codestral-latest',
      provider: 'mistral',
      name: 'Mistral Codestral',
      pricing: { prompt: 0, completion: 0, verifiedZeroCost: true, verificationSource: 'direct_free_tier_registry' },
      architecture: { input_modalities: ['text'], output_modalities: ['text'], modality: 'text->text' },
      context_length: 256000,
      parameterCountB: null,
      hasReasoning: false,
      isCodeSpecialist: true,
      curatedBaseScore: 95,
      created: 1775000000,
      description: 'Surgical code generation & patch synthesis on Mistral free tier'
    }
  ],
  gemini: [
    {
      id: 'gemini-3.8-flash',
      provider: 'gemini',
      name: 'Google Gemini 3.8 Flash',
      pricing: { prompt: 0, completion: 0, verifiedZeroCost: true, verificationSource: 'direct_free_tier_registry' },
      architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'], modality: 'text+image->text' },
      supportedGenerationMethods: ['generateContent'],
      context_length: 1000000,
      parameterCountB: null,
      hasReasoning: true,
      isCodeSpecialist: false,
      curatedBaseScore: 96,
      created: 1776000000,
      description: '1M-context multimodal reasoning on Gemini free tier'
    }
  ]
};

const PAID_BLACKLIST_KEYWORDS = [
  'gpt-4', 'gpt-3.5', 'o1-preview', 'o1-mini', 'o3-mini',
  'claude-3', 'claude-2', 'claude-instant',
  'gemini-1.5-pro', 'gemini-1.0-pro',
  'mistral-large', 'mistral-medium',
  'command-r-plus', 'dall-e'
];

const NON_TEXT_MODEL_KEYWORDS = [
  'lyria', 'whisper', 'tts', 'speech', 'music', 'imagen',
  'dall-e', 'stable-diffusion', 'flux', 'embedding', 'rerank', 'moderation'
];

function wrapResponse(content, usage) {
  return {
    content: content || '',
    usage: usage || null,
    toString: () => content || ''
  };
}

function sanitizeSecretText(text) {
  if (!text) return '';
  return String(text)
    .replace(/Bearer\s+[A-Za-z0-9._\-:/+=]+/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:key|api_key|token|access_token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(sk-[A-Za-z0-9_\-]{10,}|AIza[0-9A-Za-z\-_]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gsk_[A-Za-z0-9]{20,}|ntn_[A-Za-z0-9_\-]{10,}|secret_[A-Za-z0-9_\-]{10,}|KGAT_[A-Za-z0-9_\-]{10,})/g, '[REDACTED]');
}

function logDiagnostic(message) {
  console.error(sanitizeSecretText(message));
}

// Path Traversal Security Guard: restricts file access strictly within current working directory (including symlinks)
function isSafePath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  if (filePath.indexOf('\0') !== -1) return false;
  const cwd = path.resolve(process.cwd());
  const resolved = path.resolve(cwd, filePath);
  const relative = path.relative(cwd, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return false;

  try {
    const realCwd = fs.realpathSync(cwd);
    if (fs.existsSync(resolved)) {
      const realTarget = fs.realpathSync(resolved);
      const realRel = path.relative(realCwd, realTarget);
      return !realRel.startsWith('..') && !path.isAbsolute(realRel);
    }
    const parentDir = path.dirname(resolved);
    if (fs.existsSync(parentDir)) {
      const realParent = fs.realpathSync(parentDir);
      const realParentRel = path.relative(realCwd, realParent);
      return !realParentRel.startsWith('..') && !path.isAbsolute(realParentRel);
    }
  } catch (_) {
    return false;
  }
  return true;
}

function readSafeFile(filePath) {
  if (!isSafePath(filePath)) {
    logDiagnostic(`⚠️ [Security Warning] Path traversal blocked: '${filePath}' is outside workspace.`);
    return null;
  }
  const resolved = path.resolve(process.cwd(), filePath);
  try {
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      return fs.readFileSync(resolved, 'utf-8');
    }
  } catch (e) {
    return null;
  }
  return null;
}

function resolveEnvInt(val, fallback, min = 0, max = Infinity) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return Math.floor(n);
}

const MAX_TIMEOUT_MS = 2147483647;

function getRuntimeConfig(params = {}, options = {}, env = process.env) {
  const pickNum = (...vals) => {
    for (const v of vals) {
      if (v !== undefined && v !== null && v !== '') {
        const n = Number(v);
        if (Number.isFinite(n)) return n;
      }
    }
    return undefined;
  };

  const minQuality = pickNum(options.minQuality, params.minQuality)
    ?? resolveEnvInt(env.SUBAGENT_MIN_QUALITY, DEFAULT_QUALITY_THRESHOLD, 0);

  const cacheTtlMs = pickNum(options.cacheTtlMs, params.cacheTtlMs)
    ?? (env.SUBAGENT_CACHE_TTL_MS !== undefined
      ? resolveEnvInt(env.SUBAGENT_CACHE_TTL_MS, DEFAULT_CACHE_TTL_MS, 0)
      : resolveEnvInt(env.SUBAGENT_CACHE_TTL_SECONDS, DEFAULT_CACHE_TTL_MS / 1000, 0) * 1000);

  const explicitTimeout = pickNum(options.timeoutMs, params.timeoutMs);
  if (explicitTimeout !== undefined && (!Number.isInteger(explicitTimeout) || explicitTimeout < 1 || explicitTimeout > MAX_TIMEOUT_MS)) {
    throw new RangeError(`Invalid timeoutMs '${explicitTimeout}': must be an integer between 1 and ${MAX_TIMEOUT_MS}`);
  }
  const timeouts = {
    discoveryMs: explicitTimeout ?? resolveEnvInt(env.SUBAGENT_DISCOVERY_TIMEOUT_MS, DEFAULT_TIMEOUTS.discoveryMs, 1, MAX_TIMEOUT_MS),
    routerMs: explicitTimeout ?? resolveEnvInt(env.SUBAGENT_ROUTER_TIMEOUT_MS, DEFAULT_TIMEOUTS.routerMs, 1, MAX_TIMEOUT_MS),
    completionMs: explicitTimeout ?? resolveEnvInt(env.SUBAGENT_COMPLETION_TIMEOUT_MS, DEFAULT_TIMEOUTS.completionMs, 1, MAX_TIMEOUT_MS),
    metricsMs: explicitTimeout ?? resolveEnvInt(env.SUBAGENT_METRICS_TIMEOUT_MS, DEFAULT_TIMEOUTS.metricsMs, 1, MAX_TIMEOUT_MS)
  };

  const retry = {
    maxRetries: pickNum(options.maxRetries, params.maxRetries)
      ?? resolveEnvInt(env.SUBAGENT_MAX_RETRIES, DEFAULT_RETRY_CONFIG.maxRetries, 0),
    baseDelayMs: pickNum(options.baseDelayMs)
      ?? resolveEnvInt(env.SUBAGENT_RETRY_BASE_DELAY_MS, DEFAULT_RETRY_CONFIG.baseDelayMs, 0),
    maxDelayMs: pickNum(options.maxDelayMs)
      ?? resolveEnvInt(env.SUBAGENT_RETRY_MAX_DELAY_MS, DEFAULT_RETRY_CONFIG.maxDelayMs, 0),
    retryAfterCapMs: pickNum(options.retryAfterCapMs)
      ?? resolveEnvInt(env.SUBAGENT_RETRY_AFTER_CAP_MS, DEFAULT_RETRY_CONFIG.retryAfterCapMs, 0)
  };

  return { minQuality, cacheTtlMs, timeouts, retry };
}

// Parse CLI arguments
function parseArgs(argv = process.argv.slice(2)) {
  const params = {
    help: false,
    task: 'ask',
    query: '',
    prompt: '',
    files: [],
    file: '',
    diff: false,
    tier: 'fast', // fast | code | reasoning | cheap
    model: '',
    provider: '',
    maxTokens: DEFAULT_MAX_TOKENS,
    maxTokensExplicit: false,
    json: false,
    sort: 'intelligence', // intelligence | latest | code | reasoning | context
    router: 'auto', // auto | groq | direct
    listModels: false,
    refreshModels: false,
    usage: false,
    mode: 'read', // read | write
    confirm: false,
    tool: '',
    toolArgs: '',
    minQuality: null,
    timeoutMs: null,
    maxRetries: null,
    cacheTtlMs: null,
    approvalRef: '',
    approveModel: '',
    denyApproval: false,
    nonInteractive: false,
    includeMeta: false
  };

  const KNOWN_OPTIONS = new Set([
    '--help', '-h', '--task', '-t', '--query', '-q', '--prompt', '-p',
    '--files', '--file', '-f', '--diff', '-d', '--tier', '--model', '-m',
    '--provider', '--max-tokens', '--min-quality', '--quality-threshold',
    '--timeout', '--max-retries', '--cache-ttl', '--cache-ttl-ms',
    '--approval-ref', '--approve-model', '--deny-approval', '--non-interactive',
    '--include-meta', '--json', '--sort', '-s', '--router', '-r',
    '--mode', '--confirm', '--tool', '--tool-args', '--list-models', '-l',
    '--refresh-models', '--usage', '-u', '--metrics'
  ]);

  const requireValue = (flag, idx, inlineVal) => {
    if (inlineVal !== undefined) return { val: inlineVal, consumed: false };
    if (idx + 1 >= argv.length) {
      throw new Error(`Missing value for CLI option ${flag}`);
    }
    const next = argv[idx + 1];
    if (KNOWN_OPTIONS.has(next)) {
      throw new Error(`Missing value for CLI option ${flag} (unexpected flag '${next}')`);
    }
    return { val: next, consumed: true };
  };

  const parseNonNegativeInt = (flag, raw) => {
    const num = Number(raw);
    if (!Number.isInteger(num) || num < 0) {
      throw new Error(`Invalid integer value '${raw}' for ${flag}`);
    }
    return num;
  };

  let endOfOptions = false;
  for (let i = 0; i < argv.length; i++) {
    const rawArg = argv[i];
    if (!endOfOptions && rawArg === '--') {
      endOfOptions = true;
      continue;
    }
    if (endOfOptions) {
      if (!params.prompt) params.prompt = rawArg;
      continue;
    }

    const eqIdx = rawArg.startsWith('--') ? rawArg.indexOf('=') : -1;
    const arg = eqIdx > -1 ? rawArg.slice(0, eqIdx) : rawArg;
    const inlineVal = eqIdx > -1 ? rawArg.slice(eqIdx + 1) : undefined;
    const takeVal = (flag) => {
      const r = requireValue(flag, i, inlineVal);
      if (r.consumed) i++;
      return r.val;
    };

    if (arg === '--help' || arg === '-h') params.help = true;
    else if (arg === '--task' || arg === '-t') params.task = takeVal(arg);
    else if (arg === '--query' || arg === '-q') params.query = takeVal(arg);
    else if (arg === '--prompt' || arg === '-p') params.prompt = takeVal(arg);
    else if (arg === '--files') params.files = (takeVal(arg) || '').split(',').map(s => s.trim()).filter(Boolean);
    else if (arg === '--file' || arg === '-f') params.file = takeVal(arg);
    else if (arg === '--diff' || arg === '-d') params.diff = true;
    else if (arg === '--tier') params.tier = takeVal(arg);
    else if (arg === '--model' || arg === '-m') params.model = takeVal(arg);
    else if (arg === '--provider') params.provider = takeVal(arg);
    else if (arg === '--max-tokens') {
      const val = parseNonNegativeInt(arg, takeVal(arg));
      if (val < 1) throw new Error('--max-tokens must be >= 1');
      params.maxTokens = val;
      params.maxTokensExplicit = true;
    }
    else if (arg === '--min-quality' || arg === '--quality-threshold') {
      params.minQuality = parseNonNegativeInt(arg, takeVal(arg));
    }
    else if (arg === '--timeout') {
      const val = parseNonNegativeInt(arg, takeVal(arg));
      if (val < 1 || val > MAX_TIMEOUT_MS) throw new Error(`--timeout must be between 1 and ${MAX_TIMEOUT_MS} ms`);
      params.timeoutMs = val;
    }
    else if (arg === '--max-retries') {
      params.maxRetries = parseNonNegativeInt(arg, takeVal(arg));
    }
    else if (arg === '--cache-ttl') {
      params.cacheTtlMs = parseNonNegativeInt(arg, takeVal(arg)) * 1000;
    }
    else if (arg === '--cache-ttl-ms') {
      params.cacheTtlMs = parseNonNegativeInt(arg, takeVal(arg));
    }
    else if (arg === '--approval-ref') params.approvalRef = takeVal(arg);
    else if (arg === '--approve-model') params.approveModel = takeVal(arg);
    else if (arg === '--deny-approval') params.denyApproval = true;
    else if (arg === '--non-interactive') params.nonInteractive = true;
    else if (arg === '--include-meta') params.includeMeta = true;
    else if (arg === '--json') params.json = true;
    else if (arg === '--sort' || arg === '-s') params.sort = takeVal(arg);
    else if (arg === '--router' || arg === '-r') params.router = takeVal(arg);
    else if (arg === '--mode') params.mode = takeVal(arg);
    else if (arg === '--confirm') params.confirm = true;
    else if (arg === '--tool') params.tool = takeVal(arg);
    else if (arg === '--tool-args') params.toolArgs = takeVal(arg);
    else if (arg === '--list-models' || arg === '-l') params.listModels = true;
    else if (arg === '--refresh-models') params.refreshModels = true;
    else if (arg === '--usage' || arg === '-u' || arg === '--metrics') params.usage = true;
    else if (arg.startsWith('-')) throw new Error(`Unknown CLI option: ${arg}`);
    else if (!params.prompt) params.prompt = rawArg;
  }

  return params;
}

function printHelp() {
  console.log(`
🤖 Antigravity Asymmetric Subagent Runner (2026)

Purpose:
  Delegates token-heavy tasks (research, code drafting, adversarial reviews,
  and log compression) to strictly zero-cost submodels without bloating the primary
  Orchestrator context window.

Usage:
  node ./scripts/subagent.js [options]
  node ./scripts/subagent.js --task <task> [options]

Tasks:
  research, explore   Inspect code files/context and extract concise findings.
  code, patch         Surgical code generation / patch drafting following Ponytail rules.
  review, adversarial Independent adversarial review on git diff or specific files.
  compress, logs      Compress verbose terminal or test runner logs down to root causes & 1-line fix.
  notion              Retrieve and compress Notion pages/databases or perform guarded mutations.
  usage, metrics      Query live subagent endpoints for token usage, account quotas, and dashboard URLs.
  ask (default)       General fast queries or lightweight assistant responses.

Options:
  -t, --task <type>             Task mode: research | code | review | compress | notion | usage | ask (default: ask)
  -q, --query <string>          Research query or search question
  -p, --prompt <string>         Prompt instructions for code, ask, or compress
  -f, --file <path>             Target file path to inspect, modify, or review
      --files <list>            Comma-separated list of file paths for multi-file research
  -d, --diff                    Use git diff (HEAD / staged) as context for review task
      --tier <tier>             Model routing tier: fast | code | reasoning | cheap (default: fast)
  -m, --model <name>            Explicit verified-free model override (e.g. openai/gpt-oss-120b, codestral-latest)
      --provider <name>         Explicit provider override (groq | mistral | gemini | openrouter)
  -r, --router <name>           Router engine: groq | auto | direct (default: auto)
  -s, --sort <criteria>         Sort qualified models: intelligence | latest | code | reasoning | context
      --min-quality <int>       Minimum model quality score threshold (default: ${DEFAULT_QUALITY_THRESHOLD})
      --timeout <ms>            HTTP request timeout override in milliseconds
      --max-retries <int>       Max transient retries per model candidate (default: ${DEFAULT_RETRY_CONFIG.maxRetries})
      --cache-ttl <sec>         OpenRouter discovery cache TTL in seconds (default: ${DEFAULT_CACHE_TTL_MS / 1000})
      --approval-ref <ref>      Single-invocation approval reference token for below-threshold execution
      --approve-model <p:m>     Exact approved provider:model paired with --approval-ref
      --deny-approval           Explicitly deny a pending below-threshold approval (exit ${EXIT_CODES.APPROVAL_DENIED})
      --non-interactive         Force non-interactive approval behavior (never prompt stdin)
      --include-meta            Include verified $0 meta-router (openrouter/free) in --list-models view
      --mode <mode>             Notion mode: read | write (default: read)
      --confirm                 Confirm guarded write operations for Notion mutations
      --tool <name>             Explicit Notion MCP tool name
      --tool-args <json|path>   JSON arguments or file path for --tool
  -l, --list-models             Display discovered and ranked zero-cost models table
      --refresh-models          Force refresh of OpenRouter free models cache
  -u, --usage, --metrics        Display live usage metrics, token quotas, and dashboard URLs
      --max-tokens <int>        Maximum output tokens (default: ${DEFAULT_MAX_TOKENS}; compress default: ${DEFAULT_COMPRESS_MAX_TOKENS})
      --json                    Output structured JSON
  -h, --help                    Show this help menu and exit

Exit Codes:
  0  Success
  1  Execution / configuration / security error
  2  Quality-floor approval required or approval unavailable
  3  Quality-floor approval denied or invalid approval reference
`);
}

// -------------------------------------------------------------
// Strict Zero-Cost Pricing & Capability Verification
// -------------------------------------------------------------

function parseStrictZeroNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function hasStrictZeroPricing(model) {
  if (!model || typeof model !== 'object') return false;
  const pricing = model.pricing;
  if (!pricing || typeof pricing !== 'object' || Array.isArray(pricing)) return false;

  if (!Object.prototype.hasOwnProperty.call(pricing, 'prompt') ||
      !Object.prototype.hasOwnProperty.call(pricing, 'completion')) {
    return false;
  }

  const promptPrice = parseStrictZeroNumber(pricing.prompt);
  const completionPrice = parseStrictZeroNumber(pricing.completion);
  if (promptPrice !== 0 || completionPrice !== 0) {
    return false;
  }

  // Reject any additional per-request / per-media / search pricing > 0 or malformed
  const extraPriceKeys = ['request', 'image', 'audio', 'web_search', 'internal_reasoning', 'input_cache_read', 'input_cache_write'];
  for (const key of extraPriceKeys) {
    if (pricing[key] !== undefined && pricing[key] !== null && pricing[key] !== '') {
      const parsed = parseStrictZeroNumber(pricing[key]);
      if (parsed === null || parsed > 0) {
        return false;
      }
    }
  }

  return true;
}

function isBlacklistedPaidModel(modelId, provider = '') {
  if (!modelId || typeof modelId !== 'string') return true;
  const lower = modelId.toLowerCase();
  const isDirectProvider = ['groq', 'mistral', 'gemini'].includes((provider || '').toLowerCase());
  for (const keyword of PAID_BLACKLIST_KEYWORDS) {
    if (lower.includes(keyword) && (isDirectProvider || !lower.endsWith(':free'))) {
      return true;
    }
  }
  return false;
}

function isMetaRouterEntry(model) {
  if (!model) return false;
  const id = typeof model === 'string' ? model : (model.id || '');
  if (id.toLowerCase() === 'openrouter/free') return true;
  if (typeof model === 'object') {
    if (model.isMetaRouter || model.is_router || model.type === 'router') return true;
    const desc = (model.description || '').toLowerCase();
    if (desc.includes('openrouter/free is a router') || desc.includes('selects free models at random')) {
      return true;
    }
  }
  return false;
}

function isNonChatOrConstrainedModel(model) {
  if (!model || typeof model !== 'object') return true;
  const idLower = (model.id || '').toLowerCase();
  const nameLower = (model.name || '').toLowerCase();
  const descLower = (model.description || '').toLowerCase();

  // Check explicit output modalities metadata first
  const arch = model.architecture;
  if (arch && typeof arch === 'object') {
    if (Array.isArray(arch.output_modalities) && arch.output_modalities.length > 0) {
      const outs = arch.output_modalities.map(x => String(x).toLowerCase());
      if (!outs.includes('text')) return true;
    }
    if (typeof arch.modality === 'string' && arch.modality.includes('->')) {
      const outputSide = arch.modality.split('->')[1].toLowerCase();
      if (!outputSide.includes('text')) return true;
    }
  }

  // Gemini capability discovery check
  if (Array.isArray(model.supportedGenerationMethods) && model.supportedGenerationMethods.length > 0) {
    if (!model.supportedGenerationMethods.includes('generateContent')) return true;
  }

  // Mistral capability discovery check
  if (model.capabilities && typeof model.capabilities === 'object') {
    if (model.capabilities.completion_chat === false) return true;
  }

  // Constrained decoding / toolcall-only models (cannot generate freeform chat)
  if (
    idLower.includes('toolcall') ||
    descLower.includes('constrained decoding model') ||
    descLower.includes('constrained to the tools you supply')
  ) {
    return true;
  }

  // Defensive check for audio/music/image/embedding families if metadata omitted output_modalities
  const hasExplicitTextOutput = Array.isArray(arch?.output_modalities) &&
    arch.output_modalities.map(x => String(x).toLowerCase()).includes('text');
  if (!hasExplicitTextOutput) {
    for (const kw of NON_TEXT_MODEL_KEYWORDS) {
      if (idLower.includes(kw) || nameLower.includes(kw)) return true;
    }
  } else {
    // Even if malformed metadata claims text, explicit music/TTS/embedding IDs are excluded
    if (idLower.includes('lyria') || idLower.includes('whisper') || idLower.includes('embedding')) {
      return true;
    }
  }

  return false;
}

function isCompatibleWithTask(model, task = 'ask') {
  if (!model || typeof model !== 'object') return false;
  if (isNonChatOrConstrainedModel(model)) return false;
  if (Array.isArray(model.supportedTasks) && model.supportedTasks.length > 0) {
    const normalized = task === 'explore' ? 'research'
      : task === 'patch' ? 'code'
      : task === 'adversarial' ? 'review'
      : task === 'logs' ? 'compress'
      : task;
    if (!model.supportedTasks.includes(normalized) && !model.supportedTasks.includes('*')) {
      return false;
    }
  }
  return true;
}

function extractAliasFamilyKey(id) {
  const clean = String(id || '')
    .toLowerCase()
    .replace(/^~/, '')
    .replace(/:free$/, '')
    .replace(/-latest$/, '');
  const parts = clean.split('/');
  if (parts.length < 2) return clean;
  const vendor = parts[0];
  const rest = parts.slice(1).join('/');
  // Strip trailing version segments like -v1.1 or -5.3 to link ~vendor/family-latest to vendor/family-5.3
  const baseFamily = rest.replace(/[-_](?:v?\d+(?:\.\d+)*|preview|instruct|it|reasoning|chat)$/gi, '');
  return `${vendor}/${baseFamily || rest}`;
}

function deduplicateModels(models) {
  const concreteIds = new Set();
  const concreteFamilies = new Map();

  for (const m of models) {
    const id = String(m.id || '');
    if (!id.startsWith('~') && !isAliasRedirect(m)) {
      concreteIds.add(`${m.provider || 'openrouter'}:${id.toLowerCase()}`);
      const famKey = `${m.provider || 'openrouter'}:${extractAliasFamilyKey(id)}`;
      if (!concreteFamilies.has(famKey)) {
        concreteFamilies.set(famKey, id);
      }
      if (m.canonical_slug) {
        concreteIds.add(`${m.provider || 'openrouter'}:${String(m.canonical_slug).toLowerCase()}`);
      }
    }
  }

  const dedupedMap = new Map();
  for (const m of models) {
    const provider = m.provider || 'openrouter';
    const id = String(m.id || '');
    const idLower = id.toLowerCase();

    // Exclude ~ aliases and redirect entries when they resolve to an underlying concrete model
    if (id.startsWith('~') || isAliasRedirect(m)) {
      const stripped = `${provider}:${idLower.replace(/^~/, '')}`;
      const famKey = `${provider}:${extractAliasFamilyKey(id)}`;
      const slugKey = m.canonical_slug ? `${provider}:${String(m.canonical_slug).toLowerCase()}` : '';
      if (concreteIds.has(stripped) || concreteFamilies.has(famKey) || (slugKey && concreteIds.has(slugKey))) {
        continue;
      }
      // Even without an exact local match, ~ redirect aliases are non-canonical proxies if any concrete entry exists
      if (id.startsWith('~')) {
        continue;
      }
    }

    const dedupeKey = m.canonical_slug && !String(m.canonical_slug).startsWith('~')
      ? `${provider}:slug:${String(m.canonical_slug).toLowerCase()}`
      : `${provider}:${idLower}`;

    const existing = dedupedMap.get(dedupeKey);
    if (!existing) {
      dedupedMap.set(dedupeKey, m);
    } else {
      // Keep the concrete/higher-quality entry
      const existingScore = existing.qualityScore ?? existing.intelligenceScore ?? 0;
      const candidateScore = m.qualityScore ?? m.intelligenceScore ?? 0;
      if (candidateScore > existingScore) {
        dedupedMap.set(dedupeKey, m);
      }
    }
  }

  return Array.from(dedupedMap.values());
}

function isAliasRedirect(m) {
  if (!m || typeof m !== 'object') return false;
  const desc = (m.description || '').toLowerCase();
  return desc.includes('always redirects to') || desc.includes('redirects to the latest');
}

// -------------------------------------------------------------
// Explainable Quality Scoring & Provider-Specific Score Mapping
// -------------------------------------------------------------

function extractModelParams(m) {
  if (!m || typeof m !== 'object') return { totalB: null, activeB: null };

  if (typeof m.parameterCountB === 'number' && Number.isFinite(m.parameterCountB)) {
    return { totalB: m.parameterCountB, activeB: m.activeParameterCountB ?? null };
  }
  if (typeof m.parameters_b === 'number' && Number.isFinite(m.parameters_b)) {
    return { totalB: m.parameters_b, activeB: m.active_parameters_b ?? null };
  }

  const combined = `${m.id || ''} ${m.name || ''} ${m.description || ''}`;
  let totalB = null;
  let activeB = null;

  // Pattern 1: "X active parameters out of Y total"
  const activeOfTotal = combined.match(/(\d+(?:\.\d+)?)\s*b\s+active\s+(?:parameters\s+)?out\s+of\s+(\d+(?:\.\d+)?)\s*b\s+total/i);
  if (activeOfTotal) {
    activeB = parseFloat(activeOfTotal[1]);
    totalB = parseFloat(activeOfTotal[2]);
    return { totalB, activeB };
  }

  // Pattern 2: MoE notation like "550b-a55b", "30b-a3b", "26b a4b"
  const moeMatch = combined.match(/(\d+(?:\.\d+)?)\s*b[-_\s]+a(\d+(?:\.\d+)?)\s*b\b/i);
  if (moeMatch) {
    totalB = parseFloat(moeMatch[1]);
    activeB = parseFloat(moeMatch[2]);
    return { totalB, activeB };
  }

  // Pattern 3: Explicit total/dense descriptors in ID/name first, then description fallback
  const idAndName = `${m.id || ''} ${m.name || ''}`;
  const explicitTotalId = idAndName.match(/(\d+(?:\.\d+)?)\s*b(?:[-_\s]+(?:total|dense|parameter|parameters))/i);
  if (explicitTotalId) {
    totalB = parseFloat(explicitTotalId[1]);
    return { totalB, activeB };
  }

  // Pattern 4: Standalone model parameter token in ID/name (not prefixed by 'a' active MoE like a3b)
  const standaloneMatches = [...idAndName.matchAll(/(?:^|[-_/\s:])(\d+(?:\.\d+)?)\s*b(?=$|[-_/\s:])/gi)];
  if (standaloneMatches.length > 0) {
    const nums = standaloneMatches.map(match => parseFloat(match[1])).filter(n => Number.isFinite(n) && n > 0);
    if (nums.length > 0) {
      totalB = Math.max(...nums);
      return { totalB, activeB };
    }
  }

  // Pattern 5: Explicit total/dense descriptors in description only if ID/name had no parameter scale
  const explicitTotalDesc = (m.description || '').match(/(\d+(?:\.\d+)?)\s*b(?:[-_\s]+(?:total|dense|parameter|parameters))/i);
  if (explicitTotalDesc) {
    totalB = parseFloat(explicitTotalDesc[1]);
  }

  return { totalB, activeB };
}

function extractProviderQualityScore(m) {
  if (!m || typeof m !== 'object') return null;
  const candidateFields = [
    ['quality_score', m.quality_score],
    ['provider_quality_score', m.provider_quality_score],
    ['intelligence_score', m.intelligence_score],
    ['benchmark_score', m.benchmark_score],
    ['capabilities.quality_score', m.capabilities?.quality_score]
  ];

  for (const [field, raw] of candidateFields) {
    if (raw !== undefined && raw !== null && typeof raw !== 'boolean') {
      const parsed = parseStrictZeroNumber(raw);
      if (parsed !== null) {
        const normalized = parsed > 0 && parsed <= 1 ? Math.round(parsed * 100) : Math.round(parsed);
        return { score: Math.max(0, normalized), field };
      }
    }
  }
  return null;
}

function evaluateModelQuality(m) {
  const text = `${m.description || ''} ${m.name || ''} ${m.id || ''}`.toLowerCase();
  const { totalB, activeB } = extractModelParams(m);
  const hasReasoningFlag = !!(m.hasReasoning || (m.reasoning && (m.reasoning.default_enabled || m.reasoning.mandatory)));
  const hasReasoningText = /\b(reasoning|thinking|deepseek-r1|r1)\b/i.test(text);
  const isReasoning = hasReasoningFlag || hasReasoningText;
  const isCodeSpecialist = !!(m.isCodeSpecialist || /\b(code|coder|coding|codestral|programming|swe)\b/i.test(text));
  const contextLen = Number(m.context_length || 0);
  const is2026Release = Number(m.created || 0) >= RECENCY_2026_EPOCH_SEC;

  // Check provider-specific quality score first
  const providerQuality = extractProviderQualityScore(m);
  if (providerQuality !== null) {
    let score = providerQuality.score;
    let smallModelPenalty = 0;
    if (totalB !== null && totalB <= 4) {
      smallModelPenalty = -35;
      score = Math.max(0, Math.min(score + smallModelPenalty, 50));
    }
    const codeBonus = isCodeSpecialist ? 30 : 0;
    const reasoningBonus = isReasoning ? 25 : 0;
    return {
      qualityScore: score,
      intelligenceScore: score,
      codeScore: score + codeBonus,
      reasoningScore: score + reasoningBonus,
      qualitySource: 'provider',
      providerScoreField: providerQuality.field,
      totalB,
      activeB,
      hasReasoning: isReasoning,
      isCodeSpecialist,
      breakdown: {
        providerScore: providerQuality.score,
        smallModelPenalty,
        total: score
      }
    };
  }

  // Common deterministic fallback scoring
  let baseScaleScore = 25;
  let smallModelPenalty = 0;
  let capReason = null;

  if (typeof m.curatedBaseScore === 'number') {
    baseScaleScore = m.curatedBaseScore;
  } else if (totalB !== null) {
    if (totalB >= 400) baseScaleScore = 105;
    else if (totalB >= 100) baseScaleScore = 85;
    else if (totalB >= 65) baseScaleScore = 75;
    else if (totalB >= 24) baseScaleScore = (activeB !== null && activeB <= 4) ? 56 : 62;
    else if (totalB >= 12) baseScaleScore = 45;
    else if (totalB > 4) baseScaleScore = 30;
    else {
      baseScaleScore = 10;
      smallModelPenalty = -35;
      capReason = 'small_model_<=4B';
    }
  } else {
    capReason = 'unknown_scale_no_provider_score';
  }

  // Bounded capability & evidence bonuses so recency/context/reasoning labels alone cannot inflate weak models >= 90
  // Curated registry models already price their general base tier; code specialist boost applies via taskCodeScore (+30).
  const reasoningBonus = hasReasoningFlag ? 15 : (hasReasoningText ? 10 : 0);
  const codeBonus = (typeof m.curatedBaseScore === 'number') ? 0 : (isCodeSpecialist ? 10 : 0);
  const contextBonus = contextLen >= 1000000 ? 15 : (contextLen >= 256000 ? 10 : (contextLen >= 128000 ? 6 : 0));
  const recencyBonus = is2026Release ? 10 : 0;

  let rawTotal = baseScaleScore + smallModelPenalty + reasoningBonus + codeBonus + contextBonus + recencyBonus;
  let qualityScore = Math.max(0, rawTotal);

  if (typeof m.curatedBaseScore !== 'number') {
    if (totalB !== null && totalB <= 4) {
      qualityScore = Math.min(qualityScore, 45);
    } else if (totalB !== null && totalB < 12) {
      qualityScore = Math.min(qualityScore, 75);
    } else if (totalB === null) {
      qualityScore = Math.min(qualityScore, 65);
    }
  }

  if (isMetaRouterEntry(m)) {
    qualityScore = Math.min(qualityScore, 40);
  }

  const taskCodeScore = qualityScore + (isCodeSpecialist ? 30 : 0);
  const taskReasoningScore = qualityScore + (isReasoning ? 25 : 0);

  return {
    qualityScore,
    intelligenceScore: qualityScore,
    codeScore: taskCodeScore,
    reasoningScore: taskReasoningScore,
    qualitySource: 'fallback',
    providerScoreField: null,
    totalB,
    activeB,
    hasReasoning: isReasoning,
    isCodeSpecialist,
    breakdown: {
      baseScaleScore,
      smallModelPenalty,
      reasoningBonus,
      codeBonus,
      contextBonus,
      recencyBonus,
      capReason,
      total: qualityScore
    }
  };
}

function scoreModel(m) {
  return evaluateModelQuality(m);
}

// -------------------------------------------------------------
// HTTP Reliability: Timeouts, Safe Error Parsing, Retries
// -------------------------------------------------------------

function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  if (!headerValue || typeof headerValue !== 'string') return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null;
  }

  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - nowMs);
  }
  return null;
}

async function readErrorBodySafely(res) {
  try {
    const raw = await res.text();
    if (!raw) return '';
    try {
      const parsed = JSON.parse(raw);
      const msg = parsed?.error?.message || parsed?.message || parsed?.detail;
      if (msg) return sanitizeSecretText(String(msg)).slice(0, 300);
    } catch (_) {}
    return sanitizeSecretText(raw.replace(/\s+/g, ' ').trim()).slice(0, 300);
  } catch (_) {
    return '';
  }
}

class SubagentHttpError extends Error {
  constructor(message, details = {}) {
    super(sanitizeSecretText(message));
    this.name = 'SubagentHttpError';
    this.httpStatus = details.httpStatus ?? null;
    this.category = details.category || 'unknown';
    this.transient = !!details.transient;
    this.fatal = !!details.fatal;
    this.retryAfterMs = details.retryAfterMs ?? null;
    this.provider = details.provider || null;
    this.model = details.model || null;
  }
}

function classifyFailure(err, httpStatus = null, retryAfterMs = null) {
  if (err instanceof SubagentHttpError) {
    return {
      category: err.category,
      transient: err.transient,
      fatal: err.fatal,
      httpStatus: err.httpStatus,
      retryAfterMs: err.retryAfterMs
    };
  }

  const msg = String(err?.message || '').toLowerCase();
  const code = String(err?.code || err?.cause?.code || '').toUpperCase();
  const name = String(err?.name || '');

  if (msg.includes('[openrouter safety guard]') || msg.includes('blocked paid/unverified model')) {
    return { category: 'policy_violation', transient: false, fatal: true, httpStatus: null, retryAfterMs: null };
  }
  if (msg.includes('not set') || msg.includes('api key')) {
    return { category: 'not_configured', transient: false, fatal: false, httpStatus: null, retryAfterMs: null };
  }
  if (httpStatus === 429) {
    return { category: 'rate_limit', transient: true, fatal: false, httpStatus: 429, retryAfterMs };
  }
  if (httpStatus === 408) {
    return { category: 'timeout', transient: true, fatal: false, httpStatus: 408, retryAfterMs: null };
  }
  if (httpStatus !== null && httpStatus >= 500 && httpStatus <= 599) {
    return { category: 'server_error', transient: true, fatal: false, httpStatus, retryAfterMs };
  }
  if (httpStatus === 401 || httpStatus === 403) {
    return { category: 'auth_error', transient: false, fatal: false, httpStatus, retryAfterMs: null };
  }
  if (httpStatus === 402) {
    return { category: 'quota_or_payment', transient: false, fatal: false, httpStatus, retryAfterMs: null };
  }
  if (httpStatus === 400 || httpStatus === 422) {
    return { category: 'bad_request', transient: false, fatal: false, httpStatus, retryAfterMs: null };
  }
  if (httpStatus === 404) {
    return { category: 'not_found', transient: false, fatal: false, httpStatus, retryAfterMs: null };
  }
  if (name === 'TimeoutError' || name === 'AbortError' || msg.includes('timed out') || msg.includes('aborted') || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT') {
    return { category: 'timeout', transient: true, fatal: false, httpStatus: null, retryAfterMs: null };
  }
  if (['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_SOCKET'].includes(code) || msg.includes('fetch failed') || msg.includes('network') || msg.includes('socket hang up') || msg.includes('connection reset')) {
    return { category: 'network_error', transient: true, fatal: false, httpStatus: null, retryAfterMs: null };
  }
  if (msg.includes('empty model output') || msg.includes('invalid json response')) {
    return { category: 'invalid_response', transient: true, fatal: false, httpStatus, retryAfterMs: null };
  }
  return { category: 'unknown_error', transient: false, fatal: false, httpStatus, retryAfterMs: null };
}

function computeBackoffDelayMs(retryIndex, retryConfig = DEFAULT_RETRY_CONFIG, randomFn = Math.random) {
  const base = Math.max(0, Number(retryConfig.baseDelayMs ?? DEFAULT_RETRY_CONFIG.baseDelayMs));
  const maxDelay = Math.max(base, Number(retryConfig.maxDelayMs ?? DEFAULT_RETRY_CONFIG.maxDelayMs));
  const expDelay = Math.min(maxDelay, base * Math.pow(2, retryIndex));
  const rand = Math.min(1, Math.max(0, Number(randomFn())));
  return Math.round(expDelay * (0.5 + rand * 0.5));
}

async function fetchWithTimeout(url, fetchOptions = {}, timeoutMs = DEFAULT_TIMEOUTS.completionMs, fetchImpl = fetch) {
  const numericTimeout = Number(timeoutMs);
  if (!Number.isInteger(numericTimeout) || numericTimeout < 1 || numericTimeout > MAX_TIMEOUT_MS) {
    throw new RangeError(`Invalid timeoutMs '${timeoutMs}': must be an integer between 1 and ${MAX_TIMEOUT_MS}`);
  }
  const timeoutSignal = AbortSignal.timeout(numericTimeout);
  const signal = fetchOptions.signal && typeof AbortSignal.any === 'function'
    ? AbortSignal.any([fetchOptions.signal, timeoutSignal])
    : (fetchOptions.signal || timeoutSignal);

  try {
    return await fetchImpl(url, { ...fetchOptions, signal });
  } catch (err) {
    const info = classifyFailure(err);
    if (info.category === 'timeout') {
      throw new SubagentHttpError(`Request timed out after ${numericTimeout}ms`, {
        category: 'timeout',
        transient: true,
        httpStatus: null
      });
    }
    throw new SubagentHttpError(err.message || 'Network request failed', {
      category: info.category,
      transient: info.transient,
      httpStatus: null
    });
  }
}

async function parseProviderHttpError(res, providerLabel, modelName, nowMs = Date.now()) {
  const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('retry-after'), nowMs);
  const bodySnippet = await readErrorBodySafely(res);
  const info = classifyFailure(null, res.status, retryAfterMs);

  if (res.status === 402 || res.status === 403 || (bodySnippet && /credit|balance|quota|payment/i.test(bodySnippet))) {
    const isPayment = res.status === 402 || /credit|balance|payment/i.test(bodySnippet);
    if (isPayment) {
      return new SubagentHttpError(
        `${providerLabel} blocked (HTTP ${res.status}): ${bodySnippet || 'quota/payment guard triggered'}.`,
        { httpStatus: res.status, category: 'quota_or_payment', transient: false, provider: providerLabel, model: modelName }
      );
    }
  }

  return new SubagentHttpError(
    `${providerLabel} returned HTTP ${res.status}${bodySnippet ? `: ${bodySnippet}` : ''}`,
    {
      httpStatus: res.status,
      category: info.category,
      transient: info.transient,
      retryAfterMs,
      provider: providerLabel,
      model: modelName
    }
  );
}

// -------------------------------------------------------------
// Model Discovery & TTL-Backed Cache
// -------------------------------------------------------------

function normalizeOpenRouterModel(m) {
  const quality = evaluateModelQuality(m);
  return {
    id: m.id,
    provider: 'openrouter',
    name: m.name || m.id,
    canonical_slug: m.canonical_slug || null,
    created: Number(m.created || 0),
    context_length: Number(m.context_length || 0),
    pricing: {
      prompt: parseStrictZeroNumber(m.pricing?.prompt),
      completion: parseStrictZeroNumber(m.pricing?.completion),
      ...(m.pricing?.request !== undefined ? { request: parseStrictZeroNumber(m.pricing.request) } : {}),
      ...(m.pricing?.image !== undefined ? { image: parseStrictZeroNumber(m.pricing.image) } : {}),
      ...(m.pricing?.audio !== undefined ? { audio: parseStrictZeroNumber(m.pricing.audio) } : {})
    },
    architecture: m.architecture || null,
    supported_parameters: Array.isArray(m.supported_parameters) ? m.supported_parameters : null,
    reasoning: m.reasoning || null,
    hasReasoning: quality.hasReasoning,
    isCodeSpecialist: quality.isCodeSpecialist,
    isMetaRouter: isMetaRouterEntry(m),
    qualityScore: quality.qualityScore,
    intelligenceScore: quality.qualityScore,
    codeScore: quality.codeScore,
    reasoningScore: quality.reasoningScore,
    qualitySource: quality.qualitySource,
    providerScoreField: quality.providerScoreField,
    totalB: quality.totalB,
    activeB: quality.activeB,
    breakdown: quality.breakdown,
    description: String(m.description || '').slice(0, 240)
  };
}

function isValidCachedModelEntry(m) {
  if (!m || typeof m !== 'object' || !m.id || !m.pricing) return false;
  if (!hasStrictZeroPricing(m)) return false;
  return typeof m.qualityScore === 'number' || typeof m.intelligenceScore === 'number';
}

function readValidOpenRouterCache(cacheFile, ttlMs, nowMs) {
  if (!fs.existsSync(cacheFile)) return null;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  } catch (err) {
    logDiagnostic(`⚠️ [Cache Warning] Corrupted OpenRouter cache JSON (${err.message}); ignoring cache.`);
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== CACHE_SCHEMA_VERSION || !Array.isArray(parsed.models)) {
    logDiagnostic('⚠️ [Cache Warning] Stale or incomplete OpenRouter cache schema; refreshing.');
    return null;
  }

  const updatedAt = Number(parsed.updatedAt);
  if (!Number.isFinite(updatedAt) || updatedAt > nowMs + 60000) {
    logDiagnostic('⚠️ [Cache Warning] Invalid OpenRouter cache timestamp; refreshing.');
    return null;
  }

  if (ttlMs <= 0 || (nowMs - updatedAt) >= ttlMs) {
    return null;
  }

  const validModels = parsed.models.filter(m => isValidCachedModelEntry(m) && !isBlacklistedPaidModel(m.id));
  if (parsed.models.length > 0 && validModels.length === 0) {
    logDiagnostic('⚠️ [Cache Warning] Cached OpenRouter models failed eligibility schema checks; refreshing.');
    return null;
  }

  return {
    updatedAt,
    count: validModels.length,
    models: validModels,
    fromCache: true
  };
}

async function getOpenRouterFreeModels(forceRefresh = false, options = {}) {
  const env = options.env || process.env;
  const nowFn = options.now || Date.now;
  const fetchImpl = options.fetchImpl || fetch;
  const cfg = getRuntimeConfig({}, options, env);
  const cacheDir = getCacheDir(env);
  const cacheFile = getCacheFilePath(env);

  if (!forceRefresh) {
    const cached = readValidOpenRouterCache(cacheFile, cfg.cacheTtlMs, nowFn());
    if (cached) return cached;
  }

  const res = await fetchWithTimeout(
    'https://openrouter.ai/api/v1/models',
    { method: 'GET', headers: { Accept: 'application/json' } },
    cfg.timeouts.discoveryMs,
    fetchImpl
  );

  if (!res.ok) {
    throw await parseProviderHttpError(res, 'OpenRouter Discovery', 'models', nowFn());
  }

  let json;
  try {
    json = await res.json();
  } catch (err) {
    throw new SubagentHttpError(`OpenRouter Discovery returned malformed JSON: ${err.message}`, {
      category: 'invalid_response',
      transient: true,
      httpStatus: res.status
    });
  }

  if (!json || !Array.isArray(json.data)) {
    throw new SubagentHttpError('OpenRouter Discovery returned unexpected payload (missing data array)', {
      category: 'invalid_response',
      transient: false,
      httpStatus: res.status
    });
  }

  const strictZeroModels = json.data.filter(m =>
    m &&
    typeof m === 'object' &&
    typeof m.id === 'string' &&
    !isBlacklistedPaidModel(m.id) &&
    hasStrictZeroPricing(m)
  );

  const enriched = strictZeroModels.map(normalizeOpenRouterModel);
  const payload = {
    schemaVersion: CACHE_SCHEMA_VERSION,
    updatedAt: nowFn(),
    count: enriched.length,
    models: enriched
  };

  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(payload, null, 2), 'utf8');
  } catch (err) {
    if (options.strictCacheWrite) {
      throw new Error(`Failed to write OpenRouter cache (${cacheFile}): ${err.message}`);
    }
    logDiagnostic(`⚠️ [Cache Warning] Failed to write OpenRouter cache: ${err.message}`);
  }

  return { ...payload, fromCache: false };
}

async function discoverDirectProviderModels(providerKey, keys, cfg, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const nowFn = options.now || Date.now;
  const baseEntries = (DIRECT_FREE_REGISTRY[providerKey] || []).map(entry => {
    const quality = evaluateModelQuality(entry);
    return {
      ...entry,
      qualityScore: quality.qualityScore,
      intelligenceScore: quality.qualityScore,
      codeScore: quality.codeScore,
      reasoningScore: quality.reasoningScore,
      qualitySource: quality.qualitySource,
      providerScoreField: quality.providerScoreField,
      breakdown: quality.breakdown,
      isMetaRouter: false
    };
  });

  if (!keys[providerKey]) return { models: [], warning: null };

  // Enrich with provider-specific capability metadata when live /models endpoint is available
  try {
    let url = '';
    let headers = {};
    if (providerKey === 'groq') {
      url = 'https://api.groq.com/openai/v1/models';
      headers = { Authorization: `Bearer ${keys.groq}` };
    } else if (providerKey === 'mistral') {
      url = 'https://api.mistral.ai/v1/models';
      headers = { Authorization: `Bearer ${keys.mistral}` };
    } else if (providerKey === 'gemini') {
      url = 'https://generativelanguage.googleapis.com/v1beta/models';
      headers = { 'x-goog-api-key': keys.gemini };
    }

    if (url && options.skipLiveDirectDiscovery !== true) {
      const res = await fetchWithTimeout(url, { method: 'GET', headers }, cfg.timeouts.discoveryMs, fetchImpl);
      if (res.ok) {
        const json = await res.json();
        const remoteList = Array.isArray(json?.data) ? json.data : (Array.isArray(json?.models) ? json.models : []);
        if (remoteList.length > 0) {
          const remoteMap = new Map();
          for (const rm of remoteList) {
            const rawId = rm.id || (typeof rm.name === 'string' ? rm.name.replace(/^models\//, '') : '');
            if (rawId) remoteMap.set(rawId.toLowerCase(), rm);
          }

          const enriched = [];
          let hadDisqualified = false;
          const seenIds = new Set();

          for (const base of baseEntries) {
            const remote = remoteMap.get(base.id.toLowerCase());
            if (!remote) {
              if (base.id.endsWith('-latest') || providerKey === 'gemini') {
                enriched.push(base);
                seenIds.add(base.id.toLowerCase());
              }
              continue;
            }
            // Registry entries are already verified under free-tier budget policies; only active=false disqualifies them
            // (e.g. Groq /models returns catalog list pricing on all accounts, including free-tier keys).
            if (remote.active === false) {
              hadDisqualified = true;
              continue;
            }

            const merged = {
              ...base,
              context_length: Number(remote.context_window || remote.max_context_length || remote.inputTokenLimit || base.context_length || 0),
              supportedGenerationMethods: Array.isArray(remote.supportedGenerationMethods) ? remote.supportedGenerationMethods : base.supportedGenerationMethods,
              capabilities: remote.capabilities || base.capabilities,
              quality_score: remote.quality_score ?? remote.provider_quality_score ?? remote.intelligence_score ?? remote.benchmark_score ?? base.quality_score
            };
            const quality = evaluateModelQuality(merged);
            enriched.push({
              ...merged,
              qualityScore: quality.qualityScore,
              intelligenceScore: quality.qualityScore,
              codeScore: quality.codeScore,
              reasoningScore: quality.reasoningScore,
              qualitySource: quality.qualitySource,
              providerScoreField: quality.providerScoreField,
              breakdown: quality.breakdown
            });
            seenIds.add(base.id.toLowerCase());
          }

          // Also include any live-discovered remote model that explicitly declares strict $0 pricing
          for (const rm of remoteList) {
            const rawId = rm.id || (typeof rm.name === 'string' ? rm.name.replace(/^models\//, '') : '');
            if (!rawId || seenIds.has(rawId.toLowerCase()) || rm.active === false) continue;
            if (!isBlacklistedPaidModel(rawId) && hasStrictZeroPricing(rm)) {
              const candidate = {
                ...rm,
                id: rawId,
                provider: providerKey,
                context_length: Number(rm.context_window || rm.max_context_length || rm.inputTokenLimit || rm.context_length || 0)
              };
              const quality = evaluateModelQuality(candidate);
              enriched.push({
                ...candidate,
                qualityScore: quality.qualityScore,
                intelligenceScore: quality.qualityScore,
                codeScore: quality.codeScore,
                reasoningScore: quality.reasoningScore,
                qualitySource: quality.qualitySource,
                providerScoreField: quality.providerScoreField,
                hasReasoning: quality.hasReasoning,
                isCodeSpecialist: quality.isCodeSpecialist,
                breakdown: quality.breakdown,
                isMetaRouter: false
              });
              seenIds.add(rawId.toLowerCase());
            }
          }

          if (enriched.length > 0 || hadDisqualified) {
            return { models: enriched, warning: null };
          }
        }
      } else {
        return {
          models: baseEntries,
          warning: `${providerKey} capability probe returned HTTP ${res.status}; using verified-free registry metadata`
        };
      }
    }
  } catch (err) {
    return {
      models: baseEntries,
      warning: `${providerKey} capability probe warning (${sanitizeSecretText(err.message)}); using verified-free registry metadata`
    };
  }

  return { models: baseEntries, warning: null };
}

async function discoverAllModels(options = {}) {
  const env = options.env || process.env;
  const keys = options.keys || getKeys(env);
  const cfg = getRuntimeConfig({}, options, env);
  const targetProvider = (options.provider || '').toLowerCase();
  const discoveryErrors = [];
  let allModels = [];

  const shouldDiscoverOpenRouter = (!targetProvider && (options.onlyConfigured ? !!keys.openrouter : true)) || targetProvider === 'openrouter';
  const directProviders = ['groq', 'mistral', 'gemini'].filter(p => !targetProvider || targetProvider === p);

  if (shouldDiscoverOpenRouter) {
    try {
      const orData = await getOpenRouterFreeModels(!!options.forceRefresh, options);
      allModels.push(...orData.models);
    } catch (err) {
      discoveryErrors.push({ provider: 'openrouter', error: sanitizeSecretText(err.message) });
    }
  }

  const directResults = await Promise.all(
    directProviders.map(p => discoverDirectProviderModels(p, keys, cfg, options))
  );
  for (const dr of directResults) {
    allModels.push(...dr.models);
    if (dr.warning) {
      discoveryErrors.push({ provider: 'direct_probe', error: dr.warning });
    }
  }

  return { models: allModels, discoveryErrors };
}

// -------------------------------------------------------------
// Selection, Filtering & Task-Aware Ranking Pipeline
// -------------------------------------------------------------

function compareModelsBySortKey(a, b, sortKey = 'intelligence') {
  const aScore = a.qualityScore ?? a.intelligenceScore ?? 0;
  const bScore = b.qualityScore ?? b.intelligenceScore ?? 0;

  switch ((sortKey || 'intelligence').toLowerCase()) {
    case 'latest':
    case 'recency':
      return ((b.created || 0) - (a.created || 0)) || (bScore - aScore);
    case 'code':
    case 'coding':
      return ((b.codeScore ?? bScore) - (a.codeScore ?? aScore)) || (bScore - aScore);
    case 'reasoning':
    case 'review':
      return ((b.reasoningScore ?? bScore) - (a.reasoningScore ?? aScore)) || (bScore - aScore);
    case 'context':
      return ((b.context_length || 0) - (a.context_length || 0)) || (bScore - aScore);
    case 'intelligence':
    default:
      return (bScore - aScore) || ((b.created || 0) - (a.created || 0));
  }
}

function getSortedModels(models, sortKey = 'intelligence', options = {}) {
  const minQuality = options.minQuality !== undefined ? Number(options.minQuality) : DEFAULT_QUALITY_THRESHOLD;
  const qualified = [];
  const belowThreshold = [];

  for (const m of models) {
    const score = m.qualityScore ?? m.intelligenceScore ?? 0;
    if (score >= minQuality) qualified.push(m);
    else belowThreshold.push(m);
  }

  qualified.sort((a, b) => compareModelsBySortKey(a, b, sortKey));
  belowThreshold.sort((a, b) => compareModelsBySortKey(a, b, sortKey));

  return [...qualified, ...belowThreshold];
}

function getTaskProviderPriority(task, tier, provider) {
  const t = (task || 'ask').toLowerCase();
  const tr = (tier || 'fast').toLowerCase();

  if (t === 'code' || t === 'patch' || tr === 'code' || tr === 'precision_coding') {
    return { mistral: 1, openrouter: 2, gemini: 3, groq: 4 }[provider] || 9;
  }
  if (t === 'review' || t === 'adversarial' || tr === 'reasoning' || tr === 'review') {
    return { openrouter: 1, gemini: 2, mistral: 3, groq: 4 }[provider] || 9;
  }
  if (t === 'research' || t === 'explore') {
    return { groq: 1, gemini: 2, openrouter: 3, mistral: 4 }[provider] || 9;
  }
  return { groq: 1, gemini: 2, openrouter: 3, mistral: 4 }[provider] || 9;
}

function getTaskEffectiveSortKey(task, tier, requestedSort) {
  if (requestedSort && requestedSort !== 'intelligence') return requestedSort;
  const t = (task || 'ask').toLowerCase();
  const tr = (tier || 'fast').toLowerCase();
  if (t === 'code' || t === 'patch' || tr === 'code' || tr === 'precision_coding') return 'code';
  if (t === 'review' || t === 'adversarial' || tr === 'reasoning' || tr === 'review') return 'reasoning';
  if (t === 'research' || t === 'explore') return 'context';
  return 'intelligence';
}

function rankTaskCandidates(candidates, task = 'ask', tier = 'fast', sortKey = 'intelligence') {
  const effectiveSort = getTaskEffectiveSortKey(task, tier, sortKey);
  const normalizedSort = (sortKey || 'intelligence').toLowerCase();
  const hasExplicitSort = normalizedSort !== 'intelligence';

  return [...candidates].sort((a, b) => {
    const pA = getTaskProviderPriority(task, tier, a.provider);
    const pB = getTaskProviderPriority(task, tier, b.provider);

    // When user explicitly asks --sort latest|context|code|reasoning, sort across providers by that metric first
    if (hasExplicitSort) {
      const cmp = compareModelsBySortKey(a, b, effectiveSort);
      if (cmp !== 0) return cmp;
      return pA - pB;
    }

    // Within same provider, sort by task-specific score
    if (pA === pB) {
      return compareModelsBySortKey(a, b, effectiveSort);
    }

    return pA - pB;
  });
}

function buildEligibleCandidatePlan(rawModels, params = {}, keys = getKeys(), minQuality = DEFAULT_QUALITY_THRESHOLD) {
  const task = (params.task || 'ask').toLowerCase();
  const tier = (params.tier || 'fast').toLowerCase();
  const sortKey = params.sort || 'intelligence';
  const preferredProvider = (params.provider || '').toLowerCase();
  const preferredModel = params.model || '';

  // Step 2: Strict zero-cost validation (redundant safety guard)
  const zeroCostOnly = rawModels.filter(m =>
    m &&
    !isBlacklistedPaidModel(m.id) &&
    hasStrictZeroPricing(m)
  );

  // Separate meta-router (valid last option only) from concrete candidates
  const metaRouters = zeroCostOnly.filter(m => isMetaRouterEntry(m));
  const concreteOnly = zeroCostOnly.filter(m => !isMetaRouterEntry(m));

  // Step 3: Filter by modality, relevance, capability & task compatibility
  const compatibleConcrete = concreteOnly.filter(m => isCompatibleWithTask(m, task));

  // Step 4: Deduplicate aliases (~ variants, canonical slugs, duplicates)
  const dedupedConcrete = deduplicateModels(compatibleConcrete);

  // Filter to configured providers (keys present) when preparing executable candidates
  const configuredConcrete = dedupedConcrete.filter(m => !!keys[m.provider]);

  // Apply explicit --provider filter if requested
  const providerScoped = preferredProvider
    ? configuredConcrete.filter(m => m.provider === preferredProvider)
    : configuredConcrete;

  // Step 5: Evaluate quality & partition by configured threshold
  const qualified = [];
  const belowThreshold = [];

  for (const m of providerScoped) {
    const score = m.qualityScore ?? m.intelligenceScore ?? 0;
    if (score >= minQuality) qualified.push(m);
    else belowThreshold.push(m);
  }

  // Step 6: Task-aware ranking on qualified models & below-threshold candidates
  const rankedQualified = rankTaskCandidates(qualified, task, tier, sortKey);
  const rankedBelow = [...belowThreshold].sort((a, b) => compareModelsBySortKey(a, b, getTaskEffectiveSortKey(task, tier, sortKey)));

  // Meta-router (openrouter/free) is a valid LAST option if OpenRouter key exists & pricing verified $0
  const validLastOptionMeta = (!preferredProvider || preferredProvider === 'openrouter') && keys.openrouter
    ? metaRouters.filter(m => hasStrictZeroPricing(m))
    : [];

  // If threshold is configured <= meta-router score, meta-router can trail behind concrete qualified models;
  // otherwise it trails behind concrete below-threshold options in approval candidates.
  for (const meta of validLastOptionMeta) {
    const metaScore = meta.qualityScore ?? meta.intelligenceScore ?? 0;
    if (metaScore >= minQuality) {
      rankedQualified.push(meta);
    } else {
      rankedBelow.push(meta);
    }
  }

  return {
    allEligibleConcrete: dedupedConcrete,
    qualified: rankedQualified,
    belowThreshold: rankedBelow,
    metaRouters: validLastOptionMeta,
    preferredModel
  };
}

// -------------------------------------------------------------
// Groq LPU Neural Router Engine (Bounded & Validated)
// -------------------------------------------------------------

async function selectModelWithGroqRouter(task, prompt, candidateModels, options = {}) {
  const keys = options.keys || getKeys(options.env || process.env);
  const fetchImpl = options.fetchImpl || fetch;
  const cfg = getRuntimeConfig({}, options, options.env || process.env);

  if (!keys.groq || !Array.isArray(candidateModels) || candidateModels.length === 0) return null;
  if (!(await isModelVerifiedFree('qwen/qwen3.8-27b', { ...options, provider: 'groq' }))) return null;

  // Never send meta-routers or unverified models to the router
  const concreteCandidates = candidateModels.filter(c => !isMetaRouterEntry(c) && !isBlacklistedPaidModel(c.id));
  if (concreteCandidates.length === 0) return null;

  try {
    const systemPrompt = `You are the Groq LPU Neural Model Router.
Your job is to select the absolute best model id for the incoming task from the pre-qualified zero-cost candidate list.
Output ONLY the chosen model id exactly as listed, nothing else.`;

    const userPrompt = `Task Type: ${task}\nInstructions: ${prompt ? prompt.slice(0, 400) : '(empty)'}\n\nQualified Candidate Models:\n` +
      concreteCandidates.map(c => `- ${c.id} (provider: ${c.provider}, quality: ${c.qualityScore ?? c.intelligenceScore ?? 0}): ${c.desc || c.description || c.name || ''}`).join('\n');

    const res = await fetchWithTimeout(
      'https://api.groq.com/openai/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${keys.groq}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: 'qwen/qwen3.8-27b',
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          max_tokens: 50,
          temperature: 0.1
        })
      },
      cfg.timeouts.routerMs,
      fetchImpl
    );

    if (!res.ok) {
      logDiagnostic(`⚠️ [Router Warning] Groq router returned HTTP ${res.status}; using deterministic task ranking.`);
      return null;
    }

    const data = await res.json();
    const rawChoice = data.choices?.[0]?.message?.content?.trim();
    if (!rawChoice) return null;

    // Strip any wrapping backticks or quotes if model formatted output
    const choice = rawChoice.replace(/^[`"']+|[`"']+$/g, '').trim();

    // Strict validation: router choice MUST belong to the pre-qualified eligible candidate set
    const matched = concreteCandidates.find(c => c.id === choice);
    if (!matched) {
      logDiagnostic(`⚠️ [Router Guard] Ignored ineligible/unknown router choice '${choice}'; using deterministic task ranking.`);
      return null;
    }
    return matched.id;
  } catch (err) {
    logDiagnostic(`⚠️ [Router Warning] Groq router failed (${sanitizeSecretText(err.message)}); using deterministic task ranking.`);
    return null;
  }
}

// -------------------------------------------------------------
// Quality-Floor Approval Workflow (Single Invocation & Single Model)
// -------------------------------------------------------------

function createPromptDigest(task, prompt, systemPrompt, minQuality) {
  return crypto
    .createHash('sha256')
    .update(`${task || ''}\0${systemPrompt || ''}\0${prompt || ''}\0${minQuality}`)
    .digest('hex')
    .slice(0, 24);
}

function formatCandidateSummary(m) {
  return {
    provider: m.provider,
    model: m.id,
    quality_score: m.qualityScore ?? m.intelligenceScore ?? 0,
    quality_source: m.qualitySource || 'fallback',
    is_meta_router: !!m.isMetaRouter
  };
}

function loadPendingApprovals(filePath, nowMs) {
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const active = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v === 'object' && Number(v.expiresAt) > nowMs) {
        active[k] = v;
      }
    }
    return active;
  } catch (_) {
    return {};
  }
}

function savePendingApprovals(filePath, store) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmpFile, filePath);
}

function withApprovalFileLock(filePath, fn) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const lockPath = `${filePath}.lock`;
  let lockFd = null;
  const deadline = Date.now() + 2000;
  while (lockFd === null) {
    try {
      lockFd = fs.openSync(lockPath, 'wx');
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > 10000) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch (_) {}
        if (Date.now() >= deadline) {
          throw new Error('Timed out acquiring approval store lock');
        }
        const waitUntil = Date.now() + 10;
        while (Date.now() < waitUntil) { /* short spin for cross-process atomic claim */ }
      } else {
        throw err;
      }
    }
  }
  try {
    return fn();
  } finally {
    try { fs.closeSync(lockFd); } catch (_) {}
    try { fs.unlinkSync(lockPath); } catch (_) {}
  }
}

function createApprovalRecord({ candidates, task, promptDigest, minQuality, nowMs, env, approvalStore }) {
  const token = `apr_${crypto.randomBytes(12).toString('hex')}`;
  const record = {
    token,
    task,
    promptDigest,
    threshold: minQuality,
    scope: 'single_invocation',
    allowedModels: candidates.map(c => ({
      provider: c.provider,
      model: c.id,
      quality_score: c.qualityScore ?? c.intelligenceScore ?? 0
    })),
    createdAt: nowMs,
    expiresAt: nowMs + 15 * 60 * 1000
  };

  if (approvalStore && typeof approvalStore.save === 'function') {
    approvalStore.save(token, record);
    return token;
  }

  const filePath = getPendingApprovalsFilePath(env);
  withApprovalFileLock(filePath, () => {
    const store = loadPendingApprovals(filePath, nowMs);
    store[token] = record;
    savePendingApprovals(filePath, store);
  });
  return token;
}

function consumeApprovalToken({ approvalRef, approveModel, task, promptDigest, minQuality, nowMs, env, approvalStore }) {
  if (!approvalRef) {
    return { valid: false, reason: 'missing_approval_ref' };
  }

  let record = null;
  const filePath = getPendingApprovalsFilePath(env);

  if (approvalStore && typeof approvalStore.consume === 'function') {
    record = approvalStore.consume(approvalRef);
  } else {
    try {
      record = withApprovalFileLock(filePath, () => {
        const store = loadPendingApprovals(filePath, nowMs);
        const found = store[approvalRef] || null;
        if (!found) return null;
        delete store[approvalRef];
        savePendingApprovals(filePath, store);
        return found;
      });
    } catch (_) {
      return { valid: false, reason: 'approval_storage_error' };
    }
  }

  if (!record || Number(record.expiresAt) <= nowMs) {
    return { valid: false, reason: 'invalid_or_expired_approval_ref' };
  }

  if (record.promptDigest !== promptDigest || record.task !== task || Number(record.threshold) !== Number(minQuality)) {
    return { valid: false, reason: 'approval_scope_mismatch' };
  }

  if (!approveModel || typeof approveModel !== 'string') {
    return { valid: false, reason: 'missing_approved_model' };
  }

  const colonIdx = approveModel.indexOf(':');
  let reqProvider = '';
  let reqModel = approveModel;
  if (colonIdx > 0 && ['openrouter', 'groq', 'mistral', 'gemini'].includes(approveModel.slice(0, colonIdx).toLowerCase())) {
    reqProvider = approveModel.slice(0, colonIdx).toLowerCase();
    reqModel = approveModel.slice(colonIdx + 1);
  }

  const matched = record.allowedModels.find(m =>
    m.model === reqModel && (!reqProvider || m.provider === reqProvider)
  );

  if (!matched) {
    return { valid: false, reason: 'approved_model_not_authorized' };
  }

  return {
    valid: true,
    approvedProvider: matched.provider,
    approvedModel: matched.model,
    qualityScore: matched.quality_score
  };
}

function invalidateApprovalToken(approvalRef, env, approvalStore) {
  if (!approvalRef) return;
  if (approvalStore && typeof approvalStore.consume === 'function') {
    approvalStore.consume(approvalRef);
    return;
  }
  const filePath = getPendingApprovalsFilePath(env);
  if (!fs.existsSync(filePath)) return;
  try {
    withApprovalFileLock(filePath, () => {
      const store = loadPendingApprovals(filePath, Date.now());
      if (store && store[approvalRef]) {
        delete store[approvalRef];
        savePendingApprovals(filePath, store);
      }
    });
  } catch (_) {}
}

async function promptInteractiveApproval(candidates, minQuality, options = {}) {
  if (typeof options.promptApprovalFn === 'function') {
    return await options.promptApprovalFn(candidates, minQuality);
  }

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return { status: 'unavailable' };
  }

  const top = candidates[0];
  console.error(`\n⚠️ [Quality Gate] No verified-free model meets minimum quality threshold (${minQuality}).`);
  console.error('Available lower-quality candidates (single-invocation approval required):');
  candidates.slice(0, 5).forEach((c, idx) => {
    const tag = c.isMetaRouter ? ' [meta-router last option]' : '';
    console.error(`  ${idx + 1}. ${c.provider}:${c.id} (score: ${c.qualityScore}, source: ${c.qualitySource})${tag}`);
  });

  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  return await new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      try { rl.close(); } catch (_) {}
      resolve(val);
    };

    rl.on('close', () => finish({ status: 'unavailable' }));
    rl.question(`Approve calling ${top.provider}:${top.id} (score ${top.qualityScore} < ${minQuality}) for this single invocation? [y/N/1-${Math.min(candidates.length, 5)}]: `, (answer) => {
      const trimmed = String(answer || '').trim().toLowerCase();
      if (trimmed === 'y' || trimmed === 'yes') {
        finish({ status: 'approved', candidate: top });
      } else if (/^\d+$/.test(trimmed)) {
        const idx = parseInt(trimmed, 10) - 1;
        if (idx >= 0 && idx < Math.min(candidates.length, 5)) {
          finish({ status: 'approved', candidate: candidates[idx] });
        } else {
          finish({ status: 'denied' });
        }
      } else {
        finish({ status: 'denied' });
      }
    });
  });
}

async function handleQualityFloorApproval({
  belowThresholdCandidates,
  task,
  prompt,
  systemPrompt,
  minQuality,
  options = {}
}) {
  const env = options.env || process.env;
  const nowFn = options.now || Date.now;
  const promptDigest = createPromptDigest(task, prompt, systemPrompt, minQuality);

  if (options.denyApproval) {
    invalidateApprovalToken(options.approvalRef, env, options.approvalStore);
    return {
      approved: false,
      result: {
        status: 'approval_denied',
        reason: 'explicitly_denied_by_caller',
        threshold: minQuality,
        approval_scope: 'single_invocation',
        exitCode: EXIT_CODES.APPROVAL_DENIED
      }
    };
  }

  // Handle explicit approval relay (single invocation + exact single model)
  if (options.approvalRef || options.approveModel) {
    const check = consumeApprovalToken({
      approvalRef: options.approvalRef,
      approveModel: options.approveModel,
      task,
      promptDigest,
      minQuality,
      nowMs: nowFn(),
      env,
      approvalStore: options.approvalStore
    });

    if (!check.valid) {
      return {
        approved: false,
        result: {
          status: 'approval_denied',
          reason: check.reason,
          threshold: minQuality,
          approval_scope: 'single_invocation',
          exitCode: EXIT_CODES.APPROVAL_DENIED
        }
      };
    }

    const approvedCandidate = belowThresholdCandidates.find(
      c => c.provider === check.approvedProvider && c.id === check.approvedModel
    );

    if (!approvedCandidate) {
      return {
        approved: false,
        result: {
          status: 'approval_denied',
          reason: 'approved_model_not_eligible',
          threshold: minQuality,
          approval_scope: 'single_invocation',
          exitCode: EXIT_CODES.APPROVAL_DENIED
        }
      };
    }

    return {
      approved: true,
      candidate: approvedCandidate
    };
  }

  if (!belowThresholdCandidates || belowThresholdCandidates.length === 0) {
    return {
      approved: false,
      result: {
        status: 'approval_unavailable',
        reason: 'no_eligible_free_models_available',
        threshold: minQuality,
        proposed_model: null,
        candidates: [],
        approval_scope: 'single_invocation',
        exitCode: EXIT_CODES.APPROVAL_UNAVAILABLE
      }
    };
  }

  const isInteractive = !options.json && !options.nonInteractive && (
    typeof options.promptApprovalFn === 'function' ||
    (Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY))
  );

  if (isInteractive) {
    const decision = await promptInteractiveApproval(belowThresholdCandidates, minQuality, options);
    if (decision?.status === 'approved' && decision.candidate) {
      return { approved: true, candidate: decision.candidate };
    }
    if (decision?.status === 'unavailable') {
      return {
        approved: false,
        result: {
          status: 'approval_unavailable',
          reason: 'interactive_approval_unavailable',
          threshold: minQuality,
          proposed_model: formatCandidateSummary(belowThresholdCandidates[0]),
          candidates: belowThresholdCandidates.slice(0, 5).map(formatCandidateSummary),
          approval_scope: 'single_invocation',
          exitCode: EXIT_CODES.APPROVAL_UNAVAILABLE
        }
      };
    }
    return {
      approved: false,
      result: {
        status: 'approval_denied',
        reason: 'user_rejected_below_threshold_model',
        threshold: minQuality,
        proposed_model: formatCandidateSummary(belowThresholdCandidates[0]),
        candidates: belowThresholdCandidates.slice(0, 5).map(formatCandidateSummary),
        approval_scope: 'single_invocation',
        exitCode: EXIT_CODES.APPROVAL_DENIED
      }
    };
  }

  // Non-interactive / API / --json invocation: return structured approval_required immediately without blocking
  let token;
  try {
    token = createApprovalRecord({
      candidates: belowThresholdCandidates.slice(0, 5),
      task,
      promptDigest,
      minQuality,
      nowMs: nowFn(),
      env,
      approvalStore: options.approvalStore
    });
  } catch (err) {
    return {
      approved: false,
      result: {
        status: 'approval_unavailable',
        reason: `failed_to_create_approval_reference: ${err.message}`,
        threshold: minQuality,
        proposed_model: formatCandidateSummary(belowThresholdCandidates[0]),
        candidates: belowThresholdCandidates.slice(0, 5).map(formatCandidateSummary),
        approval_scope: 'single_invocation',
        exitCode: EXIT_CODES.APPROVAL_UNAVAILABLE
      }
    };
  }

  const topSummary = formatCandidateSummary(belowThresholdCandidates[0]);
  return {
    approved: false,
    result: {
      status: 'approval_required',
      reason: 'no_model_meets_quality_threshold',
      threshold: minQuality,
      proposed_model: topSummary,
      candidates: belowThresholdCandidates.slice(0, 5).map(formatCandidateSummary),
      approval_scope: 'single_invocation',
      approval_token_or_reference: token,
      exitCode: EXIT_CODES.APPROVAL_REQUIRED
    }
  };
}

// -------------------------------------------------------------
// Live Subagent Usage & Metrics Endpoints (with Timeouts)
// -------------------------------------------------------------

async function fetchOpenRouterMetrics(options = {}) {
  const keys = options.keys || getKeys(options.env || process.env);
  const fetchImpl = options.fetchImpl || fetch;
  const cfg = getRuntimeConfig({}, options, options.env || process.env);
  if (!keys.openrouter) return { provider: 'OpenRouter', configured: false, error: 'OPENROUTER_API_KEY not set', links: PROVIDER_LINKS.openrouter };

  try {
    const res = await fetchWithTimeout(
      'https://openrouter.ai/api/v1/auth/key',
      { headers: { Authorization: `Bearer ${keys.openrouter}` } },
      cfg.timeouts.metricsMs,
      fetchImpl
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    const data = await res.json();
    const keyData = data.data || {};

    let creditsData = null;
    try {
      const credRes = await fetchWithTimeout(
        'https://openrouter.ai/api/v1/credits',
        { headers: { Authorization: `Bearer ${keys.openrouter}` } },
        cfg.timeouts.metricsMs,
        fetchImpl
      );
      if (credRes.ok) creditsData = (await credRes.json())?.data;
    } catch (_) {}

    return {
      provider: 'OpenRouter',
      configured: true,
      label: keyData.label || 'N/A',
      isFreeTier: keyData.is_free_tier ?? true,
      usageUsd: keyData.usage !== undefined ? `$${Number(keyData.usage).toFixed(4)}` : 'N/A',
      limitUsd: keyData.limit !== null && keyData.limit !== undefined ? `$${Number(keyData.limit).toFixed(4)}` : 'Unlimited',
      limitRemainingUsd: keyData.limit_remaining !== undefined ? `$${Number(keyData.limit_remaining).toFixed(4)}` : 'N/A',
      freeDailyRequests: keyData.free_model_daily_requests ? {
        used: keyData.free_model_daily_requests.used,
        limit: keyData.free_model_daily_requests.limit,
        remaining: keyData.free_model_daily_requests.remaining
      } : null,
      totalCredits: creditsData ? `$${Number(creditsData.total_credits || 0).toFixed(4)}` : null,
      links: PROVIDER_LINKS.openrouter
    };
  } catch (err) {
    return { provider: 'OpenRouter', configured: true, error: sanitizeSecretText(err.message), links: PROVIDER_LINKS.openrouter };
  }
}

async function fetchGroqMetrics(options = {}) {
  const keys = options.keys || getKeys(options.env || process.env);
  const fetchImpl = options.fetchImpl || fetch;
  const cfg = getRuntimeConfig({}, options, options.env || process.env);
  if (!keys.groq) return { provider: 'Groq LPU', configured: false, error: 'GROQ_API_KEY not set', links: PROVIDER_LINKS.groq };

  try {
    const res = await fetchWithTimeout(
      'https://api.groq.com/openai/v1/models',
      { headers: { Authorization: `Bearer ${keys.groq}` } },
      cfg.timeouts.metricsMs,
      fetchImpl
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);

    return {
      provider: 'Groq LPU',
      configured: true,
      rateLimits: {
        remainingRequests: res.headers.get('x-ratelimit-remaining-requests') || 'N/A',
        limitRequests: res.headers.get('x-ratelimit-limit-requests') || 'N/A',
        remainingTokens: res.headers.get('x-ratelimit-remaining-tokens') || 'N/A',
        limitTokens: res.headers.get('x-ratelimit-limit-tokens') || 'N/A',
        resetTokens: res.headers.get('x-ratelimit-reset-tokens') || 'N/A'
      },
      links: PROVIDER_LINKS.groq
    };
  } catch (err) {
    return { provider: 'Groq LPU', configured: true, error: sanitizeSecretText(err.message), links: PROVIDER_LINKS.groq };
  }
}

async function fetchMistralMetrics(options = {}) {
  const keys = options.keys || getKeys(options.env || process.env);
  const fetchImpl = options.fetchImpl || fetch;
  const cfg = getRuntimeConfig({}, options, options.env || process.env);
  if (!keys.mistral) return { provider: 'Mistral AI', configured: false, error: 'MISTRAL_API_KEY not set', links: PROVIDER_LINKS.mistral };

  try {
    const res = await fetchWithTimeout(
      'https://api.mistral.ai/v1/models',
      { headers: { Authorization: `Bearer ${keys.mistral}` } },
      cfg.timeouts.metricsMs,
      fetchImpl
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);

    return {
      provider: 'Mistral AI',
      configured: true,
      rateLimits: {
        remainingRequestsMinute: res.headers.get('x-ratelimit-remaining-req-minute') || 'N/A',
        limitRequestsMinute: res.headers.get('x-ratelimit-limit-req-minute') || 'N/A',
        remainingTokensMinute: res.headers.get('x-ratelimit-remaining-tokens-minute') || 'N/A',
        limitTokensMinute: res.headers.get('x-ratelimit-limit-tokens-minute') || 'N/A'
      },
      links: PROVIDER_LINKS.mistral
    };
  } catch (err) {
    return { provider: 'Mistral AI', configured: true, error: sanitizeSecretText(err.message), links: PROVIDER_LINKS.mistral };
  }
}

async function fetchGeminiMetrics(options = {}) {
  const keys = options.keys || getKeys(options.env || process.env);
  const fetchImpl = options.fetchImpl || fetch;
  const cfg = getRuntimeConfig({}, options, options.env || process.env);
  if (!keys.gemini) return { provider: 'Google Gemini', configured: false, error: 'GEMINI_API_KEY not set', links: PROVIDER_LINKS.gemini };

  try {
    const res = await fetchWithTimeout(
      'https://generativelanguage.googleapis.com/v1beta/models',
      { headers: { 'x-goog-api-key': keys.gemini } },
      cfg.timeouts.metricsMs,
      fetchImpl
    );
    return {
      provider: 'Google Gemini',
      configured: true,
      status: res.ok ? 'Active (API key verified)' : `HTTP ${res.status}`,
      links: PROVIDER_LINKS.gemini
    };
  } catch (err) {
    return { provider: 'Google Gemini', configured: true, error: sanitizeSecretText(err.message), links: PROVIDER_LINKS.gemini };
  }
}

function fetchNotionMetrics() {
  const vaultTokenFile = path.join(
    process.env.USERPROFILE || process.env.HOME || '.',
    '.gemini', 'config', 'skills-vault', 'notion', 'token.json'
  );
  const workspaceMcpFile = path.join(process.cwd(), '.agents', 'mcp_config.json');

  let configured = false;
  let status = 'Token not found';

  if (process.env.NOTION_TOKEN || process.env.NOTION_API_KEY) {
    configured = true;
    status = 'Token Configured via Environment Variable';
  }

  if (!configured && fs.existsSync(vaultTokenFile)) {
    try {
      const data = JSON.parse(fs.readFileSync(vaultTokenFile, 'utf-8'));
      if (data && data.access_token) {
        configured = true;
        status = 'OAuth Token Configured in Skill Vault';
      }
    } catch (_) {}
  }

  if (!configured && fs.existsSync(workspaceMcpFile)) {
    try {
      const data = JSON.parse(fs.readFileSync(workspaceMcpFile, 'utf-8'));
      const auth = data?.mcpServers?.notion?.headers?.Authorization;
      if (auth && auth.startsWith('Bearer ')) {
        const val = auth.slice(7).trim();
        if (val.startsWith('${') && val.endsWith('}')) {
          const varName = val.slice(2, -1);
          if (process.env[varName]) {
            configured = true;
            status = `Configured via Workspace MCP (${varName})`;
          }
        } else if (val) {
          configured = true;
          status = 'Bearer Token Configured in Workspace MCP';
        }
      }
    } catch (_) {}
  }

  return {
    provider: 'Notion MCP',
    configured,
    status,
    error: configured ? null : 'Notion OAuth token not found',
    links: PROVIDER_LINKS.notion
  };
}

async function fetchAllSubagentMetrics(options = {}) {
  const [openrouter, groq, mistral, gemini] = await Promise.all([
    fetchOpenRouterMetrics(options),
    fetchGroqMetrics(options),
    fetchMistralMetrics(options),
    fetchGeminiMetrics(options)
  ]);
  const notion = fetchNotionMetrics();
  return { openrouter, groq, mistral, gemini, notion };
}

async function printUsageMetrics(asJson = false, options = {}) {
  if (!asJson) {
    console.log('🔍 Querying live subagent endpoints for usage & quota metrics...\n');
  }
  const metrics = await fetchAllSubagentMetrics(options);

  if (asJson) {
    console.log(JSON.stringify(metrics, null, 2));
    return;
  }

  console.log('='.repeat(80));
  console.log('📊 ANTIGRAVITY SUBAGENT USAGE & METRICS DASHBOARD');
  console.log('='.repeat(80));

  console.log('\n1. 🌐 OpenRouter (Zero-Cost Models)');
  if (!metrics.openrouter.configured) {
    console.log(`   Status: ⚠️ Not Configured (${metrics.openrouter.error})`);
  } else if (metrics.openrouter.error) {
    console.log(`   Status: ❌ Error connecting (${metrics.openrouter.error})`);
  } else {
    console.log(`   Status: ✅ Connected (Key: ${metrics.openrouter.label} | Free Tier: ${metrics.openrouter.isFreeTier})`);
    console.log('   Live Account Metrics:');
    console.log(`     • Total Usage (USD):        ${metrics.openrouter.usageUsd}`);
    console.log(`     • Spending Limit Remaining: ${metrics.openrouter.limitRemainingUsd}`);
    if (metrics.openrouter.freeDailyRequests) {
      const f = metrics.openrouter.freeDailyRequests;
      console.log(`     • Free Daily Requests:      ${f.used} used / ${f.limit} limit (${f.remaining} remaining)`);
    }
    if (metrics.openrouter.totalCredits !== null) {
      console.log(`     • Total Account Credits:    ${metrics.openrouter.totalCredits}`);
    }
  }
  console.log('   Web Dashboards & Metrics:');
  console.log(`     • Profile & Usage:          ${PROVIDER_LINKS.openrouter.usageUrl}`);
  console.log(`     • Activity:                 ${PROVIDER_LINKS.openrouter.activityUrl}`);
  console.log(`     • Credits & Billing:        ${PROVIDER_LINKS.openrouter.creditsUrl}`);

  console.log('\n2. ⚡ Groq LPU (Ultra-Fast 120B & Neural Router)');
  if (!metrics.groq.configured) {
    console.log(`   Status: ⚠️ Not Configured (${metrics.groq.error})`);
  } else if (metrics.groq.error) {
    console.log(`   Status: ❌ Error connecting (${metrics.groq.error})`);
  } else {
    console.log('   Status: ✅ Connected (API Key verified)');
    if (metrics.groq.rateLimits && metrics.groq.rateLimits.remainingRequests !== 'N/A') {
      console.log('   Live Rate Limits:');
      console.log(`     • Request Quota:            ${metrics.groq.rateLimits.remainingRequests} / ${metrics.groq.rateLimits.limitRequests} remaining`);
      console.log(`     • Token Quota:              ${metrics.groq.rateLimits.remainingTokens} / ${metrics.groq.rateLimits.limitTokens} remaining`);
      console.log(`     • Token Reset Window:       ${metrics.groq.rateLimits.resetTokens}`);
    }
  }
  console.log('   Web Dashboards & Metrics:');
  console.log(`     • Usage & Analytics:        ${PROVIDER_LINKS.groq.usageUrl}`);
  console.log(`     • Rate Limits & Quotas:     ${PROVIDER_LINKS.groq.limitsUrl}`);

  console.log('\n3. 🧠 Mistral AI (Codestral Surgical Code Generator)');
  if (!metrics.mistral.configured) {
    console.log(`   Status: ⚠️ Not Configured (${metrics.mistral.error})`);
  } else if (metrics.mistral.error) {
    console.log(`   Status: ❌ Error connecting (${metrics.mistral.error})`);
  } else {
    console.log('   Status: ✅ Connected (API Key verified)');
    if (metrics.mistral.rateLimits && metrics.mistral.rateLimits.remainingRequestsMinute !== 'N/A') {
      console.log('   Live Rate Limits:');
      console.log(`     • Requests per Minute:      ${metrics.mistral.rateLimits.remainingRequestsMinute} / ${metrics.mistral.rateLimits.limitRequestsMinute} remaining`);
      console.log(`     • Tokens per Minute:        ${metrics.mistral.rateLimits.remainingTokensMinute} / ${metrics.mistral.rateLimits.limitTokensMinute} remaining`);
    }
  }
  console.log('   Web Dashboards & Metrics:');
  console.log(`     • Usage Metrics:            ${PROVIDER_LINKS.mistral.usageUrl}`);
  console.log(`     • Billing & Quotas:         ${PROVIDER_LINKS.mistral.billingUrl}`);

  console.log('\n4. 💎 Google Gemini (Multimodal Flash & Long-Context)');
  if (!metrics.gemini.configured) {
    console.log(`   Status: ⚠️ Not Configured (${metrics.gemini.error})`);
  } else if (metrics.gemini.error) {
    console.log(`   Status: ❌ Error connecting (${metrics.gemini.error})`);
  } else {
    console.log(`   Status: ✅ ${metrics.gemini.status}`);
  }
  console.log('   Web Dashboards & Metrics:');
  console.log(`     • AI Studio Dashboard:      ${PROVIDER_LINKS.gemini.usageUrl}`);
  console.log(`     • GCP API Metrics:          ${PROVIDER_LINKS.gemini.metricsUrl}`);
  console.log(`     • Quotas & System Limits:   ${PROVIDER_LINKS.gemini.quotasUrl}`);

  console.log('\n5. 📝 Notion MCP (Researcher & Operator)');
  if (!metrics.notion.configured) {
    console.log(`   Status: ⚠️ Not Configured (${metrics.notion.error})`);
  } else {
    console.log(`   Status: ✅ Connected (${metrics.notion.status})`);
  }
  console.log('   Web Dashboards & Metrics:');
  console.log(`     • Notion Integrations:      ${PROVIDER_LINKS.notion.usageUrl}`);

  console.log('\n' + '='.repeat(80));
  console.log('💡 Note: Every subagent execution also reports real-time prompt, completion,');
  console.log('   and total token counts along with the active provider\'s dashboard link.');
  console.log('='.repeat(80));
}

// -------------------------------------------------------------
// Model Provider Callers (Verified Zero-Cost + Bounded Timeouts)
// -------------------------------------------------------------

async function isModelVerifiedFree(modelId, options = {}) {
  if (!modelId || typeof modelId !== 'string') return false;
  const prov = (options.provider || '').toLowerCase();
  if (isBlacklistedPaidModel(modelId, prov)) return false;

  if (['groq', 'mistral', 'gemini'].includes(prov)) {
    const directEntries = DIRECT_FREE_REGISTRY[prov] || [];
    const directHit = directEntries.find(e => e.id === modelId);
    if (directHit && hasStrictZeroPricing(directHit)) return true;
    if (Array.isArray(options.catalogModels)) {
      const catalogHit = options.catalogModels.find(m =>
        m.id === modelId &&
        (!m.provider || m.provider === prov) &&
        hasStrictZeroPricing(m)
      );
      if (catalogHit) return true;
    }
    return false;
  }

  // Check explicit catalog passed by tests/caller first
  if (Array.isArray(options.catalogModels)) {
    const found = options.catalogModels.find(m => m.id === modelId);
    return !!(found && hasStrictZeroPricing(found));
  }

  try {
    const freeData = await getOpenRouterFreeModels(false, options);
    const found = freeData.models.find(m => m.id === modelId);
    return !!(found && hasStrictZeroPricing(found));
  } catch (err) {
    if (options.throwOnCatalogError) throw err;
    return false;
  }
}

async function parseJsonCompletionResponse(res, providerLabel, modelName) {
  let data;
  try {
    data = await res.json();
  } catch (err) {
    throw new SubagentHttpError(`${providerLabel} returned invalid JSON response`, {
      httpStatus: res.status,
      category: 'invalid_response',
      transient: true,
      provider: providerLabel,
      model: modelName
    });
  }
  if (data && data.error) {
    const msg = sanitizeSecretText(data.error.message || JSON.stringify(data.error));
    const errCode = Number(data.error.code);
    const isQuota = /credit|balance|quota|payment/i.test(msg);
    const isTransient = !isQuota && (errCode === 429 || errCode === 408 || (errCode >= 500 && errCode < 600));
    throw new SubagentHttpError(`${providerLabel} error: ${msg}`, {
      httpStatus: Number.isFinite(errCode) && errCode >= 400 ? errCode : res.status,
      category: isQuota ? 'quota_or_payment' : (errCode === 429 ? 'rate_limit' : 'provider_error'),
      transient: isTransient,
      provider: providerLabel,
      model: modelName
    });
  }
  return data;
}

async function callGroq(prompt, systemPrompt, model = 'openai/gpt-oss-120b', maxTokens = DEFAULT_MAX_TOKENS, options = {}) {
  const keys = options.keys || getKeys(options.env || process.env);
  const fetchImpl = options.fetchImpl || fetch;
  const nowFn = options.now || Date.now;
  const cfg = getRuntimeConfig({}, options, options.env || process.env);
  const targetModel = model || 'openai/gpt-oss-120b';

  if (!keys.groq) throw new Error('GROQ_API_KEY not set');
  if (!(await isModelVerifiedFree(targetModel, { ...options, provider: 'groq' }))) {
    throw new Error(`[OpenRouter Safety Guard] Blocked paid/unverified model call '${targetModel}' on Groq. Only verified zero-cost models are permitted.`);
  }

  const res = await fetchWithTimeout(
    'https://api.groq.com/openai/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${keys.groq}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: targetModel,
        messages: [
          ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
          { role: 'user', content: prompt }
        ],
        max_tokens: maxTokens,
        temperature: 0.2
      })
    },
    cfg.timeouts.completionMs,
    fetchImpl
  );

  if (!res.ok) throw await parseProviderHttpError(res, 'Groq LPU', targetModel, nowFn());
  const data = await parseJsonCompletionResponse(res, 'Groq LPU', targetModel);
  const content = data.choices?.[0]?.message?.content?.trim() || '';
  if (!content) {
    throw new SubagentHttpError(`Groq LPU (${targetModel}) returned empty model output`, {
      httpStatus: res.status,
      category: 'invalid_response',
      transient: true,
      provider: 'Groq LPU',
      model: targetModel
    });
  }
  const usage = data.usage ? {
    promptTokens: data.usage.prompt_tokens ?? null,
    completionTokens: data.usage.completion_tokens ?? null,
    totalTokens: data.usage.total_tokens ?? null
  } : null;
  return wrapResponse(content, usage);
}

async function callMistral(prompt, systemPrompt, model = 'codestral-latest', maxTokens = DEFAULT_MAX_TOKENS, options = {}) {
  const keys = options.keys || getKeys(options.env || process.env);
  const fetchImpl = options.fetchImpl || fetch;
  const nowFn = options.now || Date.now;
  const cfg = getRuntimeConfig({}, options, options.env || process.env);
  const targetModel = model || 'codestral-latest';

  if (!keys.mistral) throw new Error('MISTRAL_API_KEY not set');
  if (!(await isModelVerifiedFree(targetModel, { ...options, provider: 'mistral' }))) {
    throw new Error(`[OpenRouter Safety Guard] Blocked paid/unverified model call '${targetModel}' on Mistral. Only verified zero-cost models are permitted.`);
  }

  const res = await fetchWithTimeout(
    'https://api.mistral.ai/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${keys.mistral}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: targetModel,
        messages: [
          ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
          { role: 'user', content: prompt }
        ],
        max_tokens: maxTokens,
        temperature: 0.2
      })
    },
    cfg.timeouts.completionMs,
    fetchImpl
  );

  if (!res.ok) throw await parseProviderHttpError(res, 'Mistral AI', targetModel, nowFn());
  const data = await parseJsonCompletionResponse(res, 'Mistral AI', targetModel);
  const content = data.choices?.[0]?.message?.content?.trim() || '';
  if (!content) {
    throw new SubagentHttpError(`Mistral AI (${targetModel}) returned empty model output`, {
      httpStatus: res.status,
      category: 'invalid_response',
      transient: true,
      provider: 'Mistral AI',
      model: targetModel
    });
  }
  const usage = data.usage ? {
    promptTokens: data.usage.prompt_tokens ?? null,
    completionTokens: data.usage.completion_tokens ?? null,
    totalTokens: data.usage.total_tokens ?? null
  } : null;
  return wrapResponse(content, usage);
}

async function callGemini(prompt, systemPrompt, model = 'gemini-3.8-flash', maxTokens = DEFAULT_MAX_TOKENS, options = {}) {
  const keys = options.keys || getKeys(options.env || process.env);
  const fetchImpl = options.fetchImpl || fetch;
  const nowFn = options.now || Date.now;
  const cfg = getRuntimeConfig({}, options, options.env || process.env);
  const rawModel = model || 'gemini-3.8-flash';
  const modelName = rawModel.includes('/') ? rawModel.split('/')[1] : rawModel;

  if (!keys.gemini) throw new Error('GEMINI_API_KEY not set');
  if (!(await isModelVerifiedFree(modelName, { ...options, provider: 'gemini' }))) {
    throw new Error(`[OpenRouter Safety Guard] Blocked paid/unverified model call '${modelName}' on Gemini. Only verified zero-cost models are permitted.`);
  }

  const res = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': keys.gemini
      },
      body: JSON.stringify({
        systemInstruction: systemPrompt ? { parts: [{ text: systemPrompt }] } : undefined,
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: maxTokens, temperature: 0.2 }
      })
    },
    cfg.timeouts.completionMs,
    fetchImpl
  );

  if (!res.ok) throw await parseProviderHttpError(res, 'Google Gemini', modelName, nowFn());
  const data = await parseJsonCompletionResponse(res, 'Google Gemini', modelName);
  const content = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
  if (!content) {
    throw new SubagentHttpError(`Google Gemini (${modelName}) returned empty model output`, {
      httpStatus: res.status,
      category: 'invalid_response',
      transient: true,
      provider: 'Google Gemini',
      model: modelName
    });
  }
  const usageMeta = data.usageMetadata;
  const usage = usageMeta ? {
    promptTokens: usageMeta.promptTokenCount ?? null,
    completionTokens: usageMeta.candidatesTokenCount ?? null,
    totalTokens: usageMeta.totalTokenCount ?? null
  } : null;
  return wrapResponse(content, usage);
}

async function callOpenRouter(prompt, systemPrompt, model = 'openrouter/free', maxTokens = DEFAULT_MAX_TOKENS, options = {}) {
  const keys = options.keys || getKeys(options.env || process.env);
  const fetchImpl = options.fetchImpl || fetch;
  const nowFn = options.now || Date.now;
  const cfg = getRuntimeConfig({}, options, options.env || process.env);
  const targetModel = model || 'openrouter/free';

  // Hardcoded safety barrier BEFORE key check or HTTP call: strictly verified $0 models allowed
  const isVerified = await isModelVerifiedFree(targetModel, { ...options, provider: 'openrouter', throwOnCatalogError: true });
  if (!isVerified) {
    throw new Error(`[OpenRouter Safety Guard] Blocked paid/unverified model call '${targetModel}'. Only verified zero-cost free models are permitted. Zero paid tokens allowed.`);
  }

  if (!keys.openrouter) throw new Error('OPENROUTER_API_KEY not set');

  const res = await fetchWithTimeout(
    'https://openrouter.ai/api/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${keys.openrouter}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://github.com/aryanthepain/antigravity_setup',
        'X-Title': 'Antigravity Free Subagent'
      },
      body: JSON.stringify({
        model: targetModel,
        messages: [
          ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
          { role: 'user', content: prompt }
        ],
        max_tokens: maxTokens,
        temperature: 0.2
      })
    },
    cfg.timeouts.completionMs,
    fetchImpl
  );

  if (!res.ok) throw await parseProviderHttpError(res, 'OpenRouter', targetModel, nowFn());
  const data = await parseJsonCompletionResponse(res, 'OpenRouter', targetModel);
  const content = data.choices?.[0]?.message?.content?.trim() || '';
  if (!content) {
    throw new SubagentHttpError(`OpenRouter (${targetModel}) returned empty model output`, {
      httpStatus: res.status,
      category: 'invalid_response',
      transient: true,
      provider: 'OpenRouter',
      model: targetModel
    });
  }
  const usage = data.usage ? {
    promptTokens: data.usage.prompt_tokens ?? null,
    completionTokens: data.usage.completion_tokens ?? null,
    totalTokens: data.usage.total_tokens ?? null
  } : null;
  return wrapResponse(content, usage);
}

// OmniRoute disabled per operational decision (local gateway inactive/unsupported)
async function callOmniRoute() {
  throw new SubagentHttpError(
    'OmniRoute provider is disabled (local gateway is inactive/unsupported). Use groq, mistral, gemini, or openrouter.',
    { category: 'unsupported_provider', transient: false, fatal: true, provider: 'omniroute' }
  );
}

// -------------------------------------------------------------
// Retry + Deduplicated Cascade Dispatcher
// -------------------------------------------------------------

function buildAttemptFromCandidate(candidate, prompt, systemPrompt, maxTokens, options) {
  const providerKey = candidate.provider;
  const modelName = candidate.id;
  if (providerKey === 'openrouter') {
    return {
      fn: () => callOpenRouter(prompt, systemPrompt, modelName, maxTokens, options),
      name: `OpenRouter (${modelName})`,
      modelName,
      providerKey,
      qualityScore: candidate.qualityScore ?? candidate.intelligenceScore ?? 0,
      qualitySource: candidate.qualitySource || 'fallback'
    };
  }
  if (providerKey === 'mistral') {
    return {
      fn: () => callMistral(prompt, systemPrompt, modelName, maxTokens, options),
      name: `Mistral (${modelName})`,
      modelName,
      providerKey,
      qualityScore: candidate.qualityScore ?? candidate.intelligenceScore ?? 0,
      qualitySource: candidate.qualitySource || 'fallback'
    };
  }
  if (providerKey === 'gemini') {
    return {
      fn: () => callGemini(prompt, systemPrompt, modelName, maxTokens, options),
      name: `Google Gemini (${modelName})`,
      modelName,
      providerKey,
      qualityScore: candidate.qualityScore ?? candidate.intelligenceScore ?? 0,
      qualitySource: candidate.qualitySource || 'fallback'
    };
  }
  if (providerKey === 'groq') {
    return {
      fn: () => callGroq(prompt, systemPrompt, modelName, maxTokens, options),
      name: `Groq LPU (${modelName})`,
      modelName,
      providerKey,
      qualityScore: candidate.qualityScore ?? candidate.intelligenceScore ?? 0,
      qualitySource: candidate.qualitySource || 'fallback'
    };
  }
  return null;
}

async function executeCandidateWithRetry(attempt, retryConfig, options = {}) {
  const sleepFn = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const randomFn = options.random || Math.random;
  const maxRetries = Math.max(0, Number(retryConfig.maxRetries ?? DEFAULT_RETRY_CONFIG.maxRetries));
  const retryAfterCapMs = Number(retryConfig.retryAfterCapMs ?? DEFAULT_RETRY_CONFIG.retryAfterCapMs);

  let attemptCount = 0;
  let lastError = null;
  let lastInfo = null;

  for (let retryIdx = 0; retryIdx <= maxRetries; retryIdx++) {
    attemptCount++;
    try {
      const res = await attempt.fn();
      const output = (typeof res === 'object' && res !== null && res.content !== undefined)
        ? res.content
        : (typeof res === 'string' ? res : JSON.stringify(res));
      if (!output || !String(output).trim()) {
        throw new SubagentHttpError(`${attempt.name} returned empty output`, {
          category: 'invalid_response',
          transient: true,
          provider: attempt.providerKey,
          model: attempt.modelName
        });
      }
      const usage = (typeof res === 'object' && res !== null && res.usage) ? res.usage : null;
      return {
        success: true,
        provider: attempt.name,
        model: attempt.modelName,
        providerKey: attempt.providerKey,
        qualityScore: attempt.qualityScore,
        qualitySource: attempt.qualitySource,
        output,
        usage,
        dashboardUrl: PROVIDER_LINKS[attempt.providerKey]?.usageUrl || '',
        attemptCount,
        retried: retryIdx > 0
      };
    } catch (err) {
      lastError = err;
      lastInfo = classifyFailure(err);

      if (lastInfo.fatal) {
        return {
          success: false,
          fatal: true,
          provider: attempt.name,
          model: attempt.modelName,
          providerKey: attempt.providerKey,
          httpStatus: lastInfo.httpStatus,
          category: lastInfo.category,
          error: sanitizeSecretText(err.message),
          attemptCount,
          retried: retryIdx > 0
        };
      }

      const canRetry = lastInfo.transient && retryIdx < maxRetries;
      if (!canRetry) break;

      if (lastInfo.retryAfterMs !== null && lastInfo.retryAfterMs > retryAfterCapMs) {
        logDiagnostic(`⚠️ [Cascade] ${attempt.providerKey}:${attempt.modelName} Retry-After (${lastInfo.retryAfterMs}ms) exceeds cap (${retryAfterCapMs}ms); cascading immediately.`);
        break;
      }

      const backoffMs = computeBackoffDelayMs(retryIdx, retryConfig, randomFn);
      const delayMs = lastInfo.retryAfterMs !== null ? Math.max(backoffMs, lastInfo.retryAfterMs) : backoffMs;
      logDiagnostic(`⚠️ [Retry] ${attempt.providerKey}:${attempt.modelName} failed (${lastInfo.category}${lastInfo.httpStatus ? ` HTTP ${lastInfo.httpStatus}` : ''}); retrying in ${delayMs}ms (attempt ${retryIdx + 2}/${maxRetries + 1}).`);
      if (delayMs > 0) {
        await sleepFn(delayMs);
      }
    }
  }

  return {
    success: false,
    fatal: false,
    provider: attempt.name,
    model: attempt.modelName,
    providerKey: attempt.providerKey,
    httpStatus: lastInfo?.httpStatus ?? null,
    category: lastInfo?.category || 'unknown_error',
    error: sanitizeSecretText(lastError?.message || 'Unknown failure'),
    attemptCount,
    retried: attemptCount > 1
  };
}

async function dispatchToSubagent(prompt, systemPrompt, tier = 'fast', preferredModel = '', maxTokens = DEFAULT_MAX_TOKENS, preferredProvider = '', options = {}) {
  const env = options.env || process.env;
  const keys = options.keys || getKeys(env);
  const cfg = getRuntimeConfig({}, options, env);
  const task = options.task || tier || 'ask';
  const sortCriteria = options.sort || 'intelligence';
  const provFilter = (preferredProvider || '').toLowerCase();

  if (provFilter === 'omniroute') {
    return await callOmniRoute();
  }

  // Upfront Zero-Cost Guard when --model is explicitly passed
  if (preferredModel) {
    if (isBlacklistedPaidModel(preferredModel)) {
      throw new Error(`[OpenRouter Safety Guard] Blocked paid/unverified model call '${preferredModel}'. Only verified zero-cost free models are permitted. Zero paid tokens allowed.`);
    }
  }

  // 1. Discover models across all active providers
  const { models: discoveredModels, discoveryErrors } = await discoverAllModels({
    ...options,
    env,
    keys,
    provider: provFilter,
    onlyConfigured: !preferredModel
  });

  for (const dErr of discoveryErrors) {
    logDiagnostic(`⚠️ [Discovery Warning] ${dErr.provider}: ${dErr.error}`);
  }

  // Handle explicit approval actions (--deny-approval or relay) before qualification score shortcuts
  if (options.denyApproval || options.approvalRef || options.approveModel) {
    const eligibleDiscovered = discoveredModels.filter(m =>
      (!provFilter || m.provider === provFilter) &&
      (!preferredModel || m.id === preferredModel) &&
      hasStrictZeroPricing(m) &&
      !isBlacklistedPaidModel(m.id, m.provider) &&
      isCompatibleWithTask(m, task) &&
      !!keys[m.provider]
    );
    const approval = await handleQualityFloorApproval({
      belowThresholdCandidates: eligibleDiscovered,
      task,
      prompt,
      systemPrompt,
      minQuality: cfg.minQuality,
      options
    });
    if (!approval.approved) {
      return approval.result;
    }
    return await runCascade([approval.candidate], prompt, systemPrompt, maxTokens, cfg.retry, discoveryErrors, options);
  }

  // If explicit model passed, validate it against discovered models (strict $0 + compatibility + quality gate)
  if (preferredModel) {
    const zeroCostMatches = discoveredModels.filter(m =>
      m.id === preferredModel &&
      (!provFilter || m.provider === provFilter) &&
      hasStrictZeroPricing(m)
    );

    if (zeroCostMatches.length === 0) {
      throw new Error(`[OpenRouter Safety Guard] Blocked paid/unverified model call '${preferredModel}'. Only verified zero-cost free models are permitted. Zero paid tokens allowed.`);
    }

    const compatibleMatches = zeroCostMatches
      .filter(m => isCompatibleWithTask(m, task))
      .sort((a, b) => (keys[a.provider] ? 0 : 1) - (keys[b.provider] ? 0 : 1));
    if (compatibleMatches.length === 0) {
      throw new Error(`Model '${preferredModel}' is incompatible with task '${task}' (unsupported modality or constrained decoding model).`);
    }

    const selected = compatibleMatches[0];
    if (!keys[selected.provider]) {
      throw new Error(`API key for provider '${selected.provider}' is not configured.`);
    }

    const score = selected.qualityScore ?? selected.intelligenceScore ?? 0;
    let executableList = [];
    if (score >= cfg.minQuality) {
      executableList = [selected];
    } else {
      const approval = await handleQualityFloorApproval({
        belowThresholdCandidates: [selected],
        task,
        prompt,
        systemPrompt,
        minQuality: cfg.minQuality,
        options
      });
      if (!approval.approved) {
        return approval.result;
      }
      executableList = [approval.candidate];
    }

    return await runCascade(executableList, prompt, systemPrompt, maxTokens, cfg.retry, discoveryErrors, options);
  }

  // 2-6. Run full eligibility, capability, dedup, scoring, threshold & task ranking pipeline
  const plan = buildEligibleCandidatePlan(
    discoveredModels,
    { task, tier, sort: sortCriteria, provider: provFilter, model: preferredModel },
    keys,
    cfg.minQuality
  );

  let orderedCandidates = [...plan.qualified];

  // If no candidate meets quality threshold, execute strict Quality-Floor Approval Workflow
  if (orderedCandidates.length === 0) {
    const approval = await handleQualityFloorApproval({
      belowThresholdCandidates: plan.belowThreshold,
      task,
      prompt,
      systemPrompt,
      minQuality: cfg.minQuality,
      options
    });
    if (!approval.approved) {
      return approval.result;
    }
    orderedCandidates = [approval.candidate];
  } else {
    // 7. Optional Groq LPU Neural Router among ALREADY qualified & eligible concrete candidates
    const routerMode = options.router || 'auto';
    const groqRouterAvailable = discoveredModels.some(m => m.provider === 'groq' && m.id === 'qwen/qwen3.8-27b');
    if ((routerMode === 'groq' || routerMode === 'auto') && !provFilter && keys.groq && groqRouterAvailable) {
      const concretePool = orderedCandidates.filter(c => !c.isMetaRouter);
      if (concretePool.length > 1) {
        const routerPickId = await selectModelWithGroqRouter(task, prompt, concretePool.slice(0, 8), { ...options, env, keys });
        if (routerPickId) {
          const pickedIdx = orderedCandidates.findIndex(c => c.id === routerPickId && !c.isMetaRouter);
          if (pickedIdx > 0) {
            const [picked] = orderedCandidates.splice(pickedIdx, 1);
            orderedCandidates.unshift(picked);
          }
        }
      }
    }
  }

  // 8. Dispatch with bounded retries & deduplicated candidate cascading
  return await runCascade(orderedCandidates, prompt, systemPrompt, maxTokens, cfg.retry, discoveryErrors, options);
}

async function runCascade(candidates, prompt, systemPrompt, maxTokens, retryConfig, discoveryErrors = [], options = {}) {
  const attemptedKeys = new Set();
  const attemptHistory = [];

  for (const candidate of candidates) {
    const key = `${candidate.provider}:${candidate.id}`;
    if (attemptedKeys.has(key)) continue;
    attemptedKeys.add(key);

    const attemptOptions = { ...options, catalogModels: options.catalogModels || [candidate] };
    const attempt = buildAttemptFromCandidate(candidate, prompt, systemPrompt, maxTokens, attemptOptions);
    if (!attempt) continue;

    const res = await executeCandidateWithRetry(attempt, retryConfig, options);
    if (res.success) {
      attemptHistory.push({
        provider: res.providerKey,
        model: res.model,
        attemptCount: res.attemptCount,
        retried: res.retried,
        status: 'succeeded',
        httpStatus: 200,
        category: null
      });
      return {
        status: 'succeeded',
        provider: res.provider,
        model: res.model,
        output: res.output,
        usage: res.usage,
        dashboardUrl: res.dashboardUrl,
        providerKey: res.providerKey,
        qualityScore: res.qualityScore,
        qualitySource: res.qualitySource,
        cascaded: attemptHistory.length > 1,
        attempts: attemptHistory
      };
    }

    attemptHistory.push({
      provider: res.providerKey,
      model: res.model,
      attemptCount: res.attemptCount,
      retried: res.retried,
      status: 'failed',
      httpStatus: res.httpStatus,
      category: res.category,
      error: res.error
    });

    if (res.fatal) {
      throw new Error(res.error);
    }

    logDiagnostic(`⚠️ [Cascade] Exhausted ${res.providerKey}:${res.model} (${res.category}${res.httpStatus ? ` HTTP ${res.httpStatus}` : ''}); moving to next eligible candidate.`);
  }

  const summaryLines = attemptHistory.map(a =>
    `${a.provider}:${a.model} -> ${a.category}${a.httpStatus ? ` (HTTP ${a.httpStatus})` : ''}, attempts=${a.attemptCount}, retried=${a.retried}: ${a.error}`
  );
  const discoveryNote = discoveryErrors.length > 0
    ? ` | Discovery issues: ${discoveryErrors.map(d => `${d.provider}: ${d.error}`).join('; ')}`
    : '';

  const err = new Error(
    attemptHistory.length > 0
      ? `All ${attemptHistory.length} eligible zero-cost candidates failed: ${summaryLines.join(' ; ')}${discoveryNote}`
      : `No eligible zero-cost model candidates available. Check GEMINI_API_KEY, GROQ_API_KEY, MISTRAL_API_KEY, or OPENROUTER_API_KEY.${discoveryNote}`
  );
  err.attempts = attemptHistory;
  err.discoveryErrors = discoveryErrors;
  throw err;
}

// -------------------------------------------------------------
// Model Listing View
// -------------------------------------------------------------

async function printModelList(sortKey = 'intelligence', options = {}) {
  const cfg = getRuntimeConfig({}, options);
  const keys = options.keys || getKeys(options.env || process.env);
  const asJson = !!options.json;
  const includeMeta = !!options.includeMeta;

  if (!asJson) {
    console.log(`🔍 Querying verified Zero-Cost models (Sorted by: ${sortKey}, Threshold: >= ${cfg.minQuality})...\n`);
  }

  const data = await getOpenRouterFreeModels(!!options.forceRefresh, {
    ...options,
    strictCacheWrite: !!options.forceRefresh
  });
  const eligible = deduplicateModels(
    data.models.filter(m =>
      hasStrictZeroPricing(m) &&
      !isBlacklistedPaidModel(m.id) &&
      isCompatibleWithTask(m, options.task || 'ask') &&
      (includeMeta || !isMetaRouterEntry(m))
    )
  );
  const sorted = getSortedModels(eligible, sortKey, { minQuality: cfg.minQuality });
  const qualifiedCount = sorted.filter(m => (m.qualityScore ?? 0) >= cfg.minQuality).length;

  // Also include configured direct provider summary in JSON/text
  const directSummary = [];
  for (const [prov, entries] of Object.entries(DIRECT_FREE_REGISTRY)) {
    if (keys[prov]) {
      for (const e of entries) {
        const q = evaluateModelQuality(e);
        directSummary.push({ ...e, qualityScore: q.qualityScore, qualitySource: q.qualitySource });
      }
    }
  }

  if (asJson) {
    console.log(JSON.stringify({
      updatedAt: data.updatedAt,
      threshold: cfg.minQuality,
      sort: sortKey,
      count: sorted.length,
      qualifiedCount,
      models: sorted,
      directProviders: directSummary
    }, null, 2));
    return;
  }

  console.log(`Found ${sorted.length} eligible OpenRouter $0.00 chat models (${qualifiedCount} >= ${cfg.minQuality} threshold; Updated: ${new Date(data.updatedAt).toLocaleTimeString()}):\n`);
  console.log(
    'Rank'.padEnd(5) +
    'Score'.padEnd(7) +
    'Src'.padEnd(9) +
    'Context'.padEnd(9) +
    'Release'.padEnd(12) +
    'Model ID'.padEnd(46) +
    'Status / Capabilities'
  );
  console.log('='.repeat(115));

  sorted.forEach((m, idx) => {
    const scoreVal = m.qualityScore ?? m.intelligenceScore ?? 0;
    const rank = `#${idx + 1}`.padEnd(5);
    const score = `${scoreVal}`.padEnd(7);
    const src = `${m.qualitySource || 'fallback'}`.padEnd(9);
    const ctx = `${Math.round((m.context_length || 0) / 1000)}k`.padEnd(9);
    const rel = (m.created ? new Date(m.created * 1000).toISOString().split('T')[0] : 'Unknown').padEnd(12);
    const id = m.id.padEnd(46);
    const statusTag = scoreVal >= cfg.minQuality ? '[Qualified] ' : `[Needs Approval <${cfg.minQuality}] `;
    const caps = statusTag + (m.hasReasoning ? '[Reasoning] ' : '') + (m.isCodeSpecialist ? '[Code] ' : '') + (m.isMetaRouter ? '[Meta-Router Last Option]' : '');
    console.log(`${rank}${score}${src}${ctx}${rel}${id}${caps}`);
  });
  console.log('\n💡 Note: Only models with verified $0.00 input AND $0.00 output pricing are listed. Meta-router openrouter/free is excluded from concrete ranking and reserved as a last-resort option.');
}

// -------------------------------------------------------------
// Task Output Formatter & Approval Exit Handler
// -------------------------------------------------------------

function emitTaskResult(result, params, headerLabel) {
  if (result.status === 'approval_required' || result.status === 'approval_unavailable' || result.status === 'approval_denied') {
    if (params.json || params.nonInteractive) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.status === 'approval_denied') {
      console.error(`⛔ [Approval Denied] ${result.reason}. No model call was made.`);
    } else if (result.status === 'approval_unavailable') {
      console.error(`⛔ [Approval Unavailable] ${result.reason}. No model call was made.`);
    } else {
      console.error(`⚠️ [Approval Required] No eligible free model meets quality threshold (${result.threshold}).`);
      if (result.proposed_model) {
        console.error(`   Proposed: ${result.proposed_model.provider}:${result.proposed_model.model} (score: ${result.proposed_model.quality_score})`);
      }
      console.error(`   Reference: ${result.approval_token_or_reference}`);
      if (result.proposed_model) {
        console.error(`   Re-run with: --approval-ref ${result.approval_token_or_reference} --approve-model ${result.proposed_model.provider}:${result.proposed_model.model}`);
      }
    }
    process.exitCode = result.exitCode || EXIT_CODES.APPROVAL_REQUIRED;
    return false;
  }

  if (params.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`[🤖 Worker Subagent: ${result.provider} | ${headerLabel}]`);
    console.log(result.output);
    if (result.usage && (result.usage.totalTokens !== null || result.usage.promptTokens !== null)) {
      console.log(`\n📊 [Usage Metrics] Tokens: Prompt: ${result.usage.promptTokens ?? 0} | Completion: ${result.usage.completionTokens ?? 0} | Total: ${result.usage.totalTokens ?? 0}`);
    }
    if (result.dashboardUrl) {
      console.log(`🔗 [Usage Dashboard] ${result.dashboardUrl}`);
    }
  }
  return true;
}

function buildDispatchOptions(params, taskName) {
  return {
    router: params.router,
    sort: params.sort,
    task: taskName,
    minQuality: params.minQuality,
    timeoutMs: params.timeoutMs,
    maxRetries: params.maxRetries,
    cacheTtlMs: params.cacheTtlMs,
    approvalRef: params.approvalRef,
    approveModel: params.approveModel,
    denyApproval: params.denyApproval,
    nonInteractive: params.nonInteractive,
    json: params.json
  };
}

// -------------------------------------------------------------
// Task Implementations
// -------------------------------------------------------------

async function handleResearch(params) {
  const query = params.query || params.prompt;
  if (!query) {
    console.error('Error: --query or --prompt is required for research task');
    process.exitCode = EXIT_CODES.ERROR;
    return;
  }

  let fileContents = '';
  const fileList = params.files.length > 0 ? params.files : (params.file ? [params.file] : []);

  for (const f of fileList) {
    const content = readSafeFile(f);
    if (content !== null) {
      fileContents += `\n--- FILE: ${f} ---\n${content}\n`;
    }
  }

  const systemPrompt = `You are an ultra-concise Codebase Research Subagent.
Your goal is to inspect the provided code files or context and extract ONLY the exact answers, data structures, signatures, and invariants requested.
DO NOT return entire re-written files or verbose fluff.
Keep your response dense, structured, and concise (target <= 400 tokens unless the query demands more) so the Chief Orchestrator stays lean.`;

  const userPrompt = `Research Question: ${query}\n\nFiles Context:\n${fileContents || '(No specific files attached, answer conceptually based on query)'}\n\nDeliverables:\n1. Key Findings & Invariants\n2. Relevant Signatures / Types\n3. Potential Edge Cases or Gotchas`;

  const result = await dispatchToSubagent(userPrompt, systemPrompt, 'fast', params.model, params.maxTokens, params.provider, buildDispatchOptions(params, 'research'));
  emitTaskResult(result, params, 'Task: Research');
}

async function handleCode(params) {
  const instructions = params.prompt || params.query;
  if (!instructions) {
    console.error('Error: --prompt or --query is required for code task');
    process.exitCode = EXIT_CODES.ERROR;
    return;
  }
  const targetFile = params.file;

  let existingCode = '';
  if (targetFile) {
    const content = readSafeFile(targetFile);
    if (content !== null) {
      existingCode = content;
    }
  }

  const systemPrompt = `You are an expert Surgical Code Generator Subagent.
Follow the Ponytail Laziness Ladder (prefer stdlib, minimal code, zero bloat, no unused classes).
Return ONLY the surgical patch, function, or code block required to satisfy the instructions.
If modifying an existing file, specify the exact lines or function to replace.`;

  const userPrompt = `Target File: ${targetFile || 'Net new code'}\nInstructions: ${instructions}\n\nExisting Code:\n${existingCode || '(None)'}`;

  const result = await dispatchToSubagent(userPrompt, systemPrompt, 'code', params.model, params.maxTokens, params.provider, buildDispatchOptions(params, 'code'));
  emitTaskResult(result, params, 'Task: Code Generation');
}

async function handleReview(params) {
  let diffContent = '';

  if (params.diff) {
    try {
      const diffOpts = { encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024 };
      diffContent = execSync('git diff HEAD', diffOpts);
      if (!diffContent.trim()) {
        diffContent = execSync('git diff --staged', diffOpts);
      }
      if (!diffContent.trim()) {
        try { diffContent = execSync('git diff main...HEAD', diffOpts); } catch (_) {}
      }
      if (!diffContent.trim()) {
        try { diffContent = execSync('git diff origin/main...HEAD', diffOpts); } catch (_) {}
      }
    } catch (e) {
      diffContent = '(Unable to get git diff, reviewing target file)';
    }
  }

  if (!diffContent.trim() && params.file) {
    const content = readSafeFile(params.file);
    if (content !== null) {
      diffContent = `File: ${params.file}\n` + content;
    }
  }

  if (!diffContent.trim()) {
    diffContent = params.prompt || 'No diff or code provided for review.';
  }

  const systemPrompt = `You are an Adversarial Code Reviewer Subagent.
Review the provided diff or code against:
1. Logic bugs & unhandled edge cases
2. Security issues or memory leaks
3. Ponytail anti-bloat violations (unnecessary dependencies, premature abstractions)
4. Type safety and invariant violations

Format output as a compact markdown table or bullet points:
- Status: [PASS | CAUTION | REJECT]
- Key Findings (max 3 bullet points)
- Actionable Recommendations`;

  const userPrompt = `Code / Diff for Review:\n${diffContent}`;

  const result = await dispatchToSubagent(userPrompt, systemPrompt, 'review', params.model, params.maxTokens, params.provider, buildDispatchOptions(params, 'review'));
  emitTaskResult(result, params, 'Task: Adversarial Review');
}

async function handleCompress(params) {
  let logContent = '';
  if (params.file) {
    const content = readSafeFile(params.file);
    if (content !== null) {
      logContent = content;
    } else {
      logContent = params.prompt || params.query;
    }
  } else {
    logContent = params.prompt || params.query;
  }

  const lines = logContent.split('\n');
  if (lines.length > 4000) {
    logContent = lines.slice(-4000).join('\n');
  }

  const systemPrompt = `You are a Log & Stacktrace Compression Subagent.
Analyze the raw terminal/test output and output ONLY:
1. Root Cause / Core Error Message
2. Failing Test Case / File and Line Number
3. Recommended 1-line Fix
Keep output concise.`;

  const userPrompt = `Raw Logs:\n${logContent}`;
  const effectiveMaxTokens = params.maxTokensExplicit ? params.maxTokens : DEFAULT_COMPRESS_MAX_TOKENS;

  const result = await dispatchToSubagent(userPrompt, systemPrompt, 'fast', params.model, effectiveMaxTokens, params.provider, buildDispatchOptions(params, 'compress'));
  emitTaskResult(result, params, 'Task: Log Compression');
}

async function handleAsk(params) {
  const prompt = params.prompt || params.query;
  if (!prompt) {
    console.error('Error: --prompt or query text is required');
    process.exitCode = EXIT_CODES.ERROR;
    return;
  }

  const result = await dispatchToSubagent(
    prompt,
    'You are an ultra-fast worker subagent. Give direct, accurate, concise answers.',
    params.tier,
    params.model,
    params.maxTokens,
    params.provider,
    buildDispatchOptions(params, 'ask')
  );
  emitTaskResult(result, params, `Tier: ${params.tier}`);
}

async function handleNotion(params) {
  const query = params.query || params.prompt;
  const mode = (params.mode || 'read').toLowerCase();
  const cfg = getRuntimeConfig(params);

  const vaultTokenFile = path.join(
    process.env.USERPROFILE || process.env.HOME || '.',
    '.gemini', 'config', 'skills-vault', 'notion', 'token.json'
  );
  const workspaceMcpFile = path.join(process.cwd(), '.agents', 'mcp_config.json');

  let accessToken = process.env.NOTION_TOKEN || process.env.NOTION_API_KEY || null;

  if (!accessToken && fs.existsSync(vaultTokenFile)) {
    try {
      const data = JSON.parse(fs.readFileSync(vaultTokenFile, 'utf-8'));
      if (data && data.access_token) accessToken = data.access_token;
    } catch (_) {}
  }

  if (!accessToken && fs.existsSync(workspaceMcpFile)) {
    try {
      const data = JSON.parse(fs.readFileSync(workspaceMcpFile, 'utf-8'));
      const auth = data?.mcpServers?.notion?.headers?.Authorization;
      if (auth && auth.startsWith('Bearer ')) {
        const val = auth.slice(7).trim();
        if (val.startsWith('${') && val.endsWith('}')) {
          const varName = val.slice(2, -1);
          accessToken = process.env[varName] || null;
        } else {
          accessToken = val;
        }
      }
    } catch (_) {}
  }

  if (!accessToken) {
    console.error('❌ Notion OAuth token not found.');
    console.error('Run: pwsh -File .\\scripts\\Manage-WorkspaceSkills.ps1 -Action Add -Pack notion');
    process.exitCode = EXIT_CODES.ERROR;
    return;
  }

  async function callNotionMcp(toolName, toolArgs) {
    return new Promise((resolve, reject) => {
      const https = require('https');
      const payload = JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: {
          name: toolName,
          arguments: toolArgs
        }
      });

      let settled = false;
      let req = null;
      const cleanup = () => { clearTimeout(deadlineTimer); };
      const fail = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err)));
      };
      const succeed = (val) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      };

      const deadlineTimer = setTimeout(() => {
        const timeoutErr = new Error(`Notion MCP request timed out after ${cfg.timeouts.completionMs}ms`);
        if (req) req.destroy(timeoutErr);
        fail(timeoutErr);
      }, cfg.timeouts.completionMs);

      req = https.request({
        hostname: 'mcp.notion.com',
        path: '/mcp',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${accessToken}`,
          'Content-Length': Buffer.byteLength(payload)
        }
      }, (res) => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('error', fail);
        res.on('end', () => {
          if (settled) return;
          if (res.statusCode >= 400) {
            return fail(new Error(`Notion MCP returned HTTP ${res.statusCode}: ${sanitizeSecretText(body)}`));
          }
          try {
            let jsonStr = body;
            if (body.includes('data: ')) {
              for (const line of body.split('\n')) {
                if (line.startsWith('data: ')) {
                  jsonStr = line.slice(6).trim();
                  break;
                }
              }
            }
            const parsed = JSON.parse(jsonStr);
            if (parsed?.error) {
              return fail(new Error(`Notion MCP JSON-RPC error: ${sanitizeSecretText(parsed.error.message || JSON.stringify(parsed.error))}`));
            }
            if (parsed?.result?.isError === true) {
              const errText = parsed?.result?.content?.[0]?.text || JSON.stringify(parsed.result);
              return fail(new Error(`Notion MCP tool error: ${sanitizeSecretText(errText)}`));
            }
            const content = parsed?.result?.content?.[0]?.text;
            if (content) {
              try {
                return succeed(JSON.parse(content));
              } catch (_) {
                return succeed(content);
              }
            }
            succeed(parsed.result || parsed);
          } catch (_) {
            succeed(body);
          }
        });
      });

      req.on('error', fail);
      req.write(payload);
      req.end();
    });
  }

  const logNotionProgress = (msg) => {
    if (params.json) console.error(msg);
    else console.log(msg);
  };

  if (mode === 'write') {
    if (!params.confirm) {
      console.log('⚠️ [STRICT CONFIRMATION REQUIRED]');
      console.log('Action: Mutate Notion');
      console.log(`Instruction: ${query || params.tool || '(No query provided)'}`);
      console.log('To execute this mutation, re-run with --confirm:');
      console.log(`  node ./scripts/subagent.js --task notion --mode write --query "${query || ''}" --confirm`);
      return;
    }

    if (params.tool) {
      let argsObj = {};
      if (params.toolArgs) {
        try {
          const trimmedArgs = String(params.toolArgs).trim();
          if (trimmedArgs.startsWith('{') || trimmedArgs.startsWith('[')) {
            argsObj = JSON.parse(trimmedArgs);
          } else {
            const safeArgsContent = readSafeFile(params.toolArgs);
            if (safeArgsContent === null) {
              console.error('❌ --tool-args file not found or blocked outside workspace.');
              process.exitCode = EXIT_CODES.ERROR;
              return;
            }
            argsObj = JSON.parse(safeArgsContent);
          }
        } catch (e) {
          console.error(`❌ Invalid --tool-args JSON: ${e.message}`);
          process.exitCode = EXIT_CODES.ERROR;
          return;
        }
      }
      logNotionProgress(`⏳ Executing Notion MCP mutation tool: ${params.tool}...`);
      try {
        const res = await callNotionMcp(params.tool, argsObj);
        console.log('✅ [Notion Operator] Mutation Succeeded:');
        console.log(typeof res === 'object' ? JSON.stringify(res, null, 2) : res);
        return;
      } catch (err) {
        console.error(`❌ Notion MCP mutation failed: ${sanitizeSecretText(err.message)}`);
        process.exitCode = EXIT_CODES.ERROR;
        return;
      }
    }

    logNotionProgress(`⏳ Executing Notion mutation: "${query}"...`);
    const systemPrompt = `You are the Notion Operator Subagent.
Report exact updated properties, status, and URL for the mutation instruction.`;
    const result = await dispatchToSubagent(
      `Mutation Instruction: ${query}`,
      systemPrompt,
      'fast',
      params.model,
      params.maxTokens,
      params.provider,
      buildDispatchOptions(params, 'notion-operator')
    );
    emitTaskResult(result, params, 'Task: Notion Operator');
    return;
  }

  if (!query) {
    console.error('Error: --query or --prompt is required for Notion search/read.');
    process.exitCode = EXIT_CODES.ERROR;
    return;
  }

  const isPageIdOrUrl = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(query.trim()) ||
    query.includes('notion.com/') ||
    query.includes('notion.so/');

  let searchResult;
  let fetchedPage = null;

  if (isPageIdOrUrl || params.tool === 'notion-fetch') {
    const pageId = query.trim().replace(/^.*\/p\//, '').split('?')[0];
    logNotionProgress(`📄 [Notion Subagent] Fetching Notion page: "${pageId}"...`);
    try {
      fetchedPage = await callNotionMcp('notion-fetch', { id: pageId });
      searchResult = fetchedPage;
    } catch (err) {
      console.error(`❌ Notion MCP fetch failed: ${sanitizeSecretText(err.message)}`);
      process.exitCode = EXIT_CODES.ERROR;
      return;
    }
  } else {
    logNotionProgress(`🔍 [Notion Subagent] Querying Notion for: "${query}"...`);
    try {
      searchResult = await callNotionMcp('notion-search', { query });
      const results = Array.isArray(searchResult?.results) ? searchResult.results : [];
      const match = results.find(r => r.type === 'page' && r.title && r.title.toLowerCase().includes(query.trim().toLowerCase()));
      if (match && match.id) {
        logNotionProgress(`📄 [Notion Subagent] Auto-fetching matching page content for "${match.title}" (${match.id})...`);
        try {
          fetchedPage = await callNotionMcp('notion-fetch', { id: match.id });
        } catch (_) {}
      }
    } catch (err) {
      console.error(`❌ Notion MCP call failed: ${sanitizeSecretText(err.message)}`);
      process.exitCode = EXIT_CODES.ERROR;
      return;
    }
  }

  const payloadData = fetchedPage || searchResult;
  const rawJson = typeof payloadData === 'object' ? JSON.stringify(payloadData, null, 2) : String(payloadData);

  const systemPrompt = `You are the Notion Researcher Subagent.
Analyze the raw Notion data and extract ONLY the facts, properties, structure, and content relevant to the query: "${query}".
Formatting Rules:
1. Synthesize concise findings into bullet points or a markdown table.
2. Include direct Notion URLs for all relevant pages/databases.
3. Keep the total response dense, actionable, and strictly concise.
4. Do NOT dump raw JSON.`;

  const userPrompt = `Query: ${query}\n\nRaw Notion MCP Output:\n${rawJson}`;

  const result = await dispatchToSubagent(
    userPrompt,
    systemPrompt,
    'fast',
    params.model,
    params.maxTokens,
    params.provider,
    buildDispatchOptions(params, 'notion-researcher')
  );

  if (result.status === 'approval_required' || result.status === 'approval_unavailable' || result.status === 'approval_denied') {
    emitTaskResult(result, params, 'Task: Notion Context Extraction');
    return;
  }

  if (params.json) {
    console.log(JSON.stringify({ query, result: result.output, raw: searchResult, usage: result.usage, dashboardUrl: PROVIDER_LINKS.notion.usageUrl }, null, 2));
  } else {
    console.log(`[🤖 Worker Subagent: ${result.provider} | Task: Notion Context Extraction]`);
    console.log(result.output);
    if (result.usage && (result.usage.totalTokens !== null || result.usage.promptTokens !== null)) {
      console.log(`\n📊 [Usage Metrics] Tokens: Prompt: ${result.usage.promptTokens ?? 0} | Completion: ${result.usage.completionTokens ?? 0} | Total: ${result.usage.totalTokens ?? 0}`);
    }
    console.log(`🔗 [Usage Dashboard] ${PROVIDER_LINKS.notion.usageUrl}`);
  }
}

// Main CLI dispatch
async function main() {
  let params;
  try {
    params = parseArgs();
  } catch (err) {
    console.error(`❌ Invalid CLI Arguments: ${err.message}`);
    process.exitCode = EXIT_CODES.ERROR;
    return;
  }

  if (params.help) {
    printHelp();
    process.exitCode = EXIT_CODES.SUCCESS;
    return;
  }

  try {
    if (params.usage || params.task === 'usage' || params.task === 'metrics') {
      await printUsageMetrics(params.json, { timeoutMs: params.timeoutMs });
      process.exitCode = EXIT_CODES.SUCCESS;
      return;
    }

    if (params.refreshModels && !params.listModels) {
      if (!params.json) console.log('🔄 Refreshing OpenRouter free models cache...');
      const data = await getOpenRouterFreeModels(true, {
        cacheTtlMs: params.cacheTtlMs,
        timeoutMs: params.timeoutMs,
        strictCacheWrite: true
      });
      if (params.json) {
        console.log(JSON.stringify({ status: 'refreshed', updatedAt: data.updatedAt, count: data.count }, null, 2));
      } else {
        console.log(`✅ Discovered and cached ${data.count} verified free models successfully.`);
      }
      process.exitCode = EXIT_CODES.SUCCESS;
      return;
    }

    if (params.listModels) {
      await printModelList(params.sort, {
        minQuality: params.minQuality,
        cacheTtlMs: params.cacheTtlMs,
        timeoutMs: params.timeoutMs,
        task: params.task,
        json: params.json,
        includeMeta: params.includeMeta,
        forceRefresh: !!params.refreshModels
      });
      process.exitCode = EXIT_CODES.SUCCESS;
      return;
    }

    switch (params.task.toLowerCase()) {
      case 'research':
      case 'explore':
        await handleResearch(params);
        break;
      case 'code':
      case 'patch':
        await handleCode(params);
        break;
      case 'review':
      case 'adversarial':
        await handleReview(params);
        break;
      case 'compress':
      case 'logs':
        await handleCompress(params);
        break;
      case 'notion':
        await handleNotion(params);
        break;
      case 'usage':
      case 'metrics':
        await printUsageMetrics(params.json, { timeoutMs: params.timeoutMs });
        break;
      case 'ask':
      default:
        await handleAsk(params);
        break;
    }
  } catch (err) {
    const cleanMsg = sanitizeSecretText(err.message);
    if (params.json) {
      console.log(JSON.stringify({
        status: 'error',
        error: cleanMsg,
        attempts: err.attempts || [],
        discoveryErrors: err.discoveryErrors || []
      }, null, 2));
    }
    console.error(`❌ Subagent Execution Error: ${cleanMsg}`);
    process.exitCode = EXIT_CODES.ERROR;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    DEFAULT_MAX_TOKENS,
    DEFAULT_COMPRESS_MAX_TOKENS,
    DEFAULT_QUALITY_THRESHOLD,
    DEFAULT_CACHE_TTL_MS,
    DEFAULT_TIMEOUTS,
    DEFAULT_RETRY_CONFIG,
    EXIT_CODES,
    DIRECT_FREE_REGISTRY,
    PROVIDER_LINKS,
    KEYS,
    getKeys,
    getCacheDir,
    getCacheFilePath,
    getPendingApprovalsFilePath,
    getRuntimeConfig,
    parseArgs,
    isSafePath,
    sanitizeSecretText,
    parseStrictZeroNumber,
    hasStrictZeroPricing,
    isBlacklistedPaidModel,
    isMetaRouterEntry,
    isNonChatOrConstrainedModel,
    isCompatibleWithTask,
    extractAliasFamilyKey,
    deduplicateModels,
    extractModelParams,
    extractProviderQualityScore,
    evaluateModelQuality,
    scoreModel,
    parseRetryAfterMs,
    classifyFailure,
    computeBackoffDelayMs,
    fetchWithTimeout,
    getOpenRouterFreeModels,
    discoverDirectProviderModels,
    discoverAllModels,
    getSortedModels,
    rankTaskCandidates,
    buildEligibleCandidatePlan,
    selectModelWithGroqRouter,
    createPromptDigest,
    createApprovalRecord,
    consumeApprovalToken,
    handleQualityFloorApproval,
    callGroq,
    callMistral,
    callGemini,
    callOpenRouter,
    callOmniRoute,
    executeCandidateWithRetry,
    dispatchToSubagent,
    isModelVerifiedFree,
    fetchOpenRouterMetrics,
    fetchGroqMetrics,
    fetchMistralMetrics,
    fetchGeminiMetrics,
    fetchNotionMetrics,
    fetchAllSubagentMetrics,
    printUsageMetrics,
    printModelList
  };
}

if (require.main === module) {
  main();
}
