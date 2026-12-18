const fs = require('fs');

const scenarioFile = process.env.SUBAGENT_MOCK_CONFIG;
if (scenarioFile && fs.existsSync(scenarioFile)) {
  const config = JSON.parse(fs.readFileSync(scenarioFile, 'utf8'));
  const traceFile = process.env.SUBAGENT_MOCK_TRACE;
  const stateFile = process.env.SUBAGENT_MOCK_STATE;

  function loadState() {
    if (stateFile && fs.existsSync(stateFile)) {
      try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch (_) {}
    }
    return { counts: {} };
  }

  function saveState(state) {
    if (stateFile) {
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
    }
  }

  function appendTrace(entry) {
    if (traceFile) {
      fs.appendFileSync(traceFile, JSON.stringify(entry) + '\n', 'utf8');
    }
  }

  function makeResponse(spec) {
    const status = spec.status ?? 200;
    const headers = new Headers(spec.headers || { 'Content-Type': 'application/json' });
    const bodyText = typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body ?? {});
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: spec.statusText || (status === 200 ? 'OK' : `HTTP ${status}`),
      headers,
      async json() {
        return JSON.parse(bodyText);
      },
      async text() {
        return bodyText;
      }
    };
  }

  globalThis.fetch = async function mockedFetch(url, init = {}) {
    const urlStr = String(url);
    const parsedBody = init.body ? (() => { try { return JSON.parse(init.body); } catch { return init.body; } })() : null;
    const model = parsedBody?.model || null;
    const key = model ? `${urlStr}::${model}` : urlStr;

    const state = loadState();
    const callNum = (state.counts[key] || 0) + 1;
    state.counts[key] = callNum;
    saveState(state);

    appendTrace({
      url: urlStr,
      method: init.method || 'GET',
      model,
      maxTokens: parsedBody?.max_tokens ?? parsedBody?.generationConfig?.maxOutputTokens ?? null,
      callNum,
      hasSignal: !!init.signal
    });

    // Find matching rule in config.rules
    for (const rule of (config.rules || [])) {
      const urlMatch = !rule.urlIncludes || urlStr.includes(rule.urlIncludes);
      const modelMatch = !rule.model || rule.model === model;
      if (!urlMatch || !modelMatch) continue;

      if (rule.delayMs) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, rule.delayMs);
          if (init.signal) {
            if (init.signal.aborted) {
              clearTimeout(timer);
              reject(init.signal.reason || Object.assign(new Error('Aborted'), { name: 'TimeoutError' }));
              return;
            }
            init.signal.addEventListener('abort', () => {
              clearTimeout(timer);
              reject(init.signal.reason || Object.assign(new Error('Aborted'), { name: 'TimeoutError' }));
            }, { once: true });
          }
        });
      }

      if (rule.throwNetworkError) {
        const err = new Error(rule.throwNetworkError.message || 'fetch failed');
        if (rule.throwNetworkError.code) err.code = rule.throwNetworkError.code;
        throw err;
      }

      if (Array.isArray(rule.sequence)) {
        const item = rule.sequence[Math.min(callNum - 1, rule.sequence.length - 1)];
        if (item.throwNetworkError) {
          const err = new Error(item.throwNetworkError.message || 'fetch failed');
          if (item.throwNetworkError.code) err.code = item.throwNetworkError.code;
          throw err;
        }
        return makeResponse(item);
      }

      return makeResponse(rule);
    }

    return makeResponse({ status: 404, body: { error: { message: `No mock rule matched ${key}` } } });
  };
}
