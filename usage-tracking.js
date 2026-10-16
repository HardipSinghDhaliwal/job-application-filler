// ── Token usage tracking ──────────────────────────────────────────────────────
// Shared by the background service worker (via importScripts) and by extension
// pages (via <script src>). Pure instrumentation: nothing here influences what
// gets sent to a provider or how a response is interpreted.
//
// Only usage numbers are stored — never prompt or response content — so the log
// stays small enough to keep a long history in chrome.storage.local.
(() => {
  const LOG_KEY = 'usageLog';
  const MAX_RECORDS = 5000;
  const MAX_AGE_DAYS = 180;

  // Published list prices in USD per 1,000,000 tokens. This is a static table:
  // it goes stale when a provider re-prices, so the dashboard shows the review
  // date next to every cost and treats an unlisted model as "no price known"
  // rather than guessing a number the user might rely on.
  const PRICING_REVIEWED = '2026-09-03';
  const PRICING = {
    claude: {
      'claude-haiku-4-5': { input: 1.00, output: 5.00 },
      'claude-sonnet-4-5': { input: 3.00, output: 15.00 },
      'claude-opus-4-1': { input: 15.00, output: 75.00 },
      'claude-3-5-haiku': { input: 0.80, output: 4.00 }
    },
    gemini: {
      'gemini-2.5-flash-lite': { input: 0.10, output: 0.40 },
      'gemini-2.5-flash': { input: 0.30, output: 2.50 },
      'gemini-2.5-pro': { input: 1.25, output: 10.00 },
      'gemini-2.0-flash': { input: 0.10, output: 0.40 }
    },
    groq: {
      'llama-3.3-70b-versatile': { input: 0.59, output: 0.79 },
      'llama-3.1-8b-instant': { input: 0.05, output: 0.08 }
    },
    cerebras: {
      'gpt-oss-120b': { input: 0.25, output: 0.69 },
      'llama-3.3-70b': { input: 0.85, output: 1.20 },
      'llama3.1-8b': { input: 0.10, output: 0.10 }
    },
    deepseek: {
      'deepseek-chat': { input: 0.27, output: 1.10 },
      'deepseek-reasoner': { input: 0.55, output: 2.19 }
    },
    // OpenRouter fronts hundreds of models at prices that change independently,
    // so there is no useful static table. Its responses can carry a real cost
    // figure, which is preferred over any estimate; ":free" variants are free.
    openrouter: {}
  };

  const FEATURE_LABELS = {
    'tailoring': 'Resume tailoring',
    'scoring': 'Job fit scoring',
    'batch-scan': 'Batch scan scoring',
    'cover-letter': 'Cover letter',
    'form-fill': 'Form fill',
    'soq': 'Statement of qualifications',
    'followup': 'Follow-up email',
    'email': 'Application email',
    'gmail-sync': 'Gmail sync parsing'
  };

  const PROVIDER_LABELS = {
    claude: 'Claude', gemini: 'Gemini', groq: 'Groq',
    cerebras: 'Cerebras', openrouter: 'OpenRouter', deepseek: 'DeepSeek'
  };

  // Fallback used only until the log has real scoring calls to average.
  const DEFAULT_SCORING_TOKENS = 6500;

  const num = value => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : 0;
  };

  // ── Extraction ──────────────────────────────────────────────────────────────
  // Each provider names these fields differently, and a provider that changes
  // its shape must not silently become zero-cost. When nothing parses, the call
  // is still recorded, flagged usageMissing, so a gap is visible in the
  // dashboard instead of quietly under-reporting spend.
  function extractUsage(provider, json, requestedModel) {
    const body = json && typeof json === 'object' ? json : {};
    const usage = body.usage || body.usageMetadata || body.token_usage || {};
    const model = String(body.model || body.modelVersion || requestedModel || '').trim();

    const input = num(
      usage.input_tokens ?? usage.prompt_tokens ?? usage.promptTokenCount ??
      usage.inputTokens ?? usage.prompt_token_count
    );
    const output = num(
      usage.output_tokens ?? usage.completion_tokens ?? usage.candidatesTokenCount ??
      usage.outputTokens ?? usage.completion_token_count
    );
    // Claude bills cache traffic as input; Gemini counts reasoning as output.
    const cacheWrite = num(usage.cache_creation_input_tokens);
    const cacheRead = num(usage.cache_read_input_tokens);
    const reasoning = num(usage.thoughtsTokenCount ?? usage.reasoning_tokens);

    const inputTokens = input + cacheWrite + cacheRead;
    const outputTokens = output + reasoning;
    const reportedTotal = num(usage.total_tokens ?? usage.totalTokenCount);
    const totalTokens = inputTokens + outputTokens || reportedTotal;

    // OpenRouter can return an authoritative charge; always prefer it.
    const reportedCost = Number(usage.cost);
    const costUsd = Number.isFinite(reportedCost) && reportedCost >= 0
      ? reportedCost
      : estimateCost(provider, model, inputTokens, outputTokens);

    return {
      provider: String(provider || '').trim() || 'unknown',
      model,
      inputTokens,
      outputTokens,
      totalTokens,
      costUsd,
      costKnown: costUsd !== null,
      usageMissing: !inputTokens && !outputTokens && !reportedTotal
    };
  }

  // Matches the longest listed model id that the returned name starts with, so
  // dated snapshots ("claude-haiku-4-5-20251001") hit their base price row.
  function priceFor(provider, model) {
    const table = PRICING[provider];
    if (!table) return null;
    const name = String(model || '').toLowerCase();
    if (!name) return null;
    let best = null;
    for (const [id, price] of Object.entries(table)) {
      const key = id.toLowerCase();
      if (!name.startsWith(key) && !name.includes(key)) continue;
      if (!best || key.length > best.key.length) best = { key, price };
    }
    return best ? best.price : null;
  }

  // Returns null — not 0 — when the price is unknown, so the UI can say so
  // rather than showing a confident $0.00 for a model that is not free.
  function estimateCost(provider, model, inputTokens, outputTokens) {
    if (provider === 'openrouter' && /:free\b/i.test(String(model || ''))) return 0;
    const price = priceFor(provider, model);
    if (!price) return null;
    return (num(inputTokens) / 1e6) * price.input + (num(outputTokens) / 1e6) * price.output;
  }

  // ── Storage ─────────────────────────────────────────────────────────────────
  const storageGet = keys => new Promise(resolve =>
    chrome.storage.local.get(keys, value => resolve(value || {})));
  const storageSet = value => new Promise((resolve, reject) =>
    chrome.storage.local.set(value, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    }));

  // Scoring a listing fires one call after another, and a form fill fires two
  // at once. Serialising read-modify-write keeps concurrent calls from
  // overwriting each other's records.
  let writeQueue = Promise.resolve();

  function pruneRecords(records) {
    const cutoff = Date.now() - MAX_AGE_DAYS * 86400000;
    const kept = records.filter(record => Number(record?.ts) >= cutoff);
    return kept.length > MAX_RECORDS ? kept.slice(kept.length - MAX_RECORDS) : kept;
  }

  async function readLog() {
    const stored = await storageGet([LOG_KEY]);
    return Array.isArray(stored[LOG_KEY]) ? stored[LOG_KEY] : [];
  }

  function recordUsage(entry) {
    const record = {
      ts: Date.now(),
      provider: String(entry?.provider || 'unknown'),
      model: String(entry?.model || ''),
      feature: String(entry?.feature || 'unknown'),
      inputTokens: num(entry?.inputTokens),
      outputTokens: num(entry?.outputTokens),
      totalTokens: num(entry?.totalTokens) || num(entry?.inputTokens) + num(entry?.outputTokens),
      costUsd: Number.isFinite(entry?.costUsd) ? Number(entry.costUsd) : null,
      usageMissing: Boolean(entry?.usageMissing)
    };
    writeQueue = writeQueue.then(async () => {
      const records = await readLog();
      records.push(record);
      await storageSet({ [LOG_KEY]: pruneRecords(records) });
    }).catch(() => {});
    // Tracking is best-effort: a storage failure must never fail the AI call.
    return writeQueue.then(() => record).catch(() => record);
  }

  async function clearLog() {
    writeQueue = writeQueue.then(() => storageSet({ [LOG_KEY]: [] })).catch(() => {});
    return writeQueue;
  }

  // ── Aggregation ─────────────────────────────────────────────────────────────
  function startOfToday(now = Date.now()) {
    const date = new Date(now);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }

  // Rolling windows, labelled as such in the UI. "This week" is ambiguous
  // across locales; "last 7 days" is not.
  function periodRanges(now = Date.now()) {
    return {
      today: startOfToday(now),
      week: now - 7 * 86400000,
      month: now - 30 * 86400000,
      all: 0
    };
  }

  function emptyTotals() {
    return { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0, costKnown: true, missing: 0 };
  }

  function addTo(totals, record) {
    totals.calls++;
    totals.inputTokens += num(record.inputTokens);
    totals.outputTokens += num(record.outputTokens);
    totals.totalTokens += num(record.totalTokens);
    if (Number.isFinite(record.costUsd)) totals.costUsd += record.costUsd;
    else totals.costKnown = false;
    if (record.usageMissing) totals.missing++;
    return totals;
  }

  function summarize(records, now = Date.now()) {
    const ranges = periodRanges(now);
    const summary = {};
    for (const [name, since] of Object.entries(ranges)) {
      const inRange = records.filter(record => Number(record.ts) >= since);
      const byProvider = {};
      const byFeature = {};
      const totals = emptyTotals();
      for (const record of inRange) {
        addTo(totals, record);
        byProvider[record.provider] = addTo(byProvider[record.provider] || emptyTotals(), record);
        byFeature[record.feature] = addTo(byFeature[record.feature] || emptyTotals(), record);
      }
      summary[name] = { totals, byProvider, byFeature };
    }
    return summary;
  }

  // Tokens per day for the last `days` days, oldest first — the dashboard chart.
  function dailySeries(records, days = 14, now = Date.now()) {
    const series = [];
    const dayStart = startOfToday(now);
    for (let offset = days - 1; offset >= 0; offset--) {
      const from = dayStart - offset * 86400000;
      const to = from + 86400000;
      const inDay = records.filter(record => Number(record.ts) >= from && Number(record.ts) < to);
      const totals = inDay.reduce((acc, record) => addTo(acc, record), emptyTotals());
      series.push({ date: new Date(from).toISOString().slice(0, 10), from, ...totals });
    }
    return series;
  }

  // ── Estimation & budget ─────────────────────────────────────────────────────
  // Averages real scoring calls when there are any, so the pre-scan estimate
  // sharpens as the log fills. Falls back to a flat default on a cold log.
  function averageScoringTokens(records, sampleSize = 50) {
    const scoring = records
      .filter(record => ['batch-scan', 'scoring'].includes(record.feature) && !record.usageMissing && record.totalTokens > 0)
      .slice(-sampleSize);
    if (!scoring.length) {
      return { tokensPerCall: DEFAULT_SCORING_TOKENS, sample: 0, source: 'default' };
    }
    const total = scoring.reduce((sum, record) => sum + num(record.totalTokens), 0);
    const inputTotal = scoring.reduce((sum, record) => sum + num(record.inputTokens), 0);
    const outputTotal = scoring.reduce((sum, record) => sum + num(record.outputTokens), 0);
    return {
      tokensPerCall: Math.round(total / scoring.length),
      inputPerCall: Math.round(inputTotal / scoring.length),
      outputPerCall: Math.round(outputTotal / scoring.length),
      sample: scoring.length,
      source: 'history'
    };
  }

  function estimateScan(records, postingCount, provider, model) {
    const average = averageScoringTokens(records);
    const calls = Math.max(0, Math.round(Number(postingCount) || 0));
    const totalTokens = calls * average.tokensPerCall;
    const inputPerCall = average.inputPerCall ?? Math.round(average.tokensPerCall * 0.94);
    const outputPerCall = average.outputPerCall ?? (average.tokensPerCall - Math.round(average.tokensPerCall * 0.94));
    const costUsd = estimateCost(provider, model, calls * inputPerCall, calls * outputPerCall);
    return {
      calls,
      tokensPerCall: average.tokensPerCall,
      totalTokens,
      costUsd,
      basis: average.source,
      sample: average.sample
    };
  }

  const BUDGET_DEFAULTS = {
    usageBudgetEnabled: false,
    usageBudgetScope: 'scan',      // 'scan' | 'daily'
    usageBudgetMetric: 'tokens',   // 'tokens' | 'cost'
    usageBudgetLimit: 500000,
    usageBudgetAction: 'block'     // 'block' | 'warn'
  };

  async function getBudget() {
    const stored = await storageGet(Object.keys(BUDGET_DEFAULTS));
    const budget = { ...BUDGET_DEFAULTS };
    for (const key of Object.keys(BUDGET_DEFAULTS)) {
      if (stored[key] !== undefined && stored[key] !== '') budget[key] = stored[key];
    }
    budget.usageBudgetEnabled = Boolean(budget.usageBudgetEnabled);
    budget.usageBudgetLimit = Number(budget.usageBudgetLimit) || 0;
    return budget;
  }

  // `spent` is what this scan has consumed so far; the daily scope adds
  // everything already logged today. Returns null when no budget applies.
  function evaluateBudget(budget, options = {}) {
    if (!budget?.usageBudgetEnabled || !(budget.usageBudgetLimit > 0)) return null;
    const metric = budget.usageBudgetMetric === 'cost' ? 'cost' : 'tokens';
    const limit = budget.usageBudgetLimit;
    const scanValue = metric === 'cost' ? options.scanCostUsd : options.scanTokens;
    const dayValue = metric === 'cost' ? options.todayCostUsd : options.todayTokens;
    const used = budget.usageBudgetScope === 'daily' ? Number(dayValue) : Number(scanValue);
    if (!Number.isFinite(used)) return null;
    const projected = used + Number(options.projected || 0);
    const scopeLabel = budget.usageBudgetScope === 'daily' ? 'daily' : 'per-scan';
    const format = value => metric === 'cost'
      ? `$${Number(value).toFixed(2)}`
      : `${Math.round(value).toLocaleString()} tokens`;
    return {
      metric,
      limit,
      used,
      projected,
      scope: budget.usageBudgetScope,
      action: budget.usageBudgetAction === 'warn' ? 'warn' : 'block',
      exceeded: used >= limit,
      willExceed: projected > limit,
      message: `This scan is projected to use ${format(projected)}, above your ${scopeLabel} budget of ${format(limit)}.`,
      stopMessage: `Scan stopped: the ${scopeLabel} budget of ${format(limit)} was reached after ${format(used)}.`
    };
  }

  // ── Export ──────────────────────────────────────────────────────────────────
  const CSV_COLUMNS = ['timestamp', 'provider', 'model', 'feature', 'inputTokens', 'outputTokens', 'totalTokens', 'costUsd', 'usageMissing'];

  function toCsv(records) {
    const escape = value => {
      const text = value === null || value === undefined ? '' : String(value);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const rows = records.map(record => [
      new Date(record.ts).toISOString(), record.provider, record.model, record.feature,
      record.inputTokens, record.outputTokens, record.totalTokens,
      Number.isFinite(record.costUsd) ? record.costUsd.toFixed(6) : '',
      record.usageMissing ? 'yes' : 'no'
    ].map(escape).join(','));
    return [CSV_COLUMNS.join(','), ...rows].join('\n');
  }

  globalThis.UsageTracking = {
    LOG_KEY, MAX_RECORDS, MAX_AGE_DAYS,
    PRICING, PRICING_REVIEWED, FEATURE_LABELS, PROVIDER_LABELS, BUDGET_DEFAULTS,
    DEFAULT_SCORING_TOKENS,
    extractUsage, estimateCost, priceFor,
    readLog, recordUsage, clearLog,
    summarize, dailySeries, periodRanges, emptyTotals,
    averageScoringTokens, estimateScan,
    getBudget, evaluateBudget,
    toCsv
  };
})();
