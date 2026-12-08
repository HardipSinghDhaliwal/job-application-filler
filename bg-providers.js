// bg-providers.js — AI provider calls: callProvider dispatch, OpenAI-compatible, Claude, Claude Code (JobBrowser), Groq, Gemini
//
// Part of the service worker: background.js loads it with importScripts.
// Moved verbatim from background.js in v1.56.0.

// ── FILL FORM ─────────────────────────────────────────────────────────────────
// ── Generic OpenAI-compatible chat caller (Groq/Cerebras/OpenRouter/DeepSeek all
// speak this format) ──
async function callOpenAICompat(url, key, model, extraHeaders, system, user, rawText = false, meta) {
  const res = await fetch(url, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` }, extraHeaders || {}),
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      max_tokens: 4096,
      temperature: 0.2
    })
  });
  if (!res.ok) {
    let msg = '';
    try { const e = await res.json(); msg = (e.error && (e.error.message || e.error)) || e.message || ''; }
    catch (_) { try { msg = (await res.text()).slice(0, 150); } catch (__) {} }
    throw new Error(`${msg || res.statusText || 'request failed'} (HTTP ${res.status}, model: ${model})`);
  }
  const json = await res.json();
  // json.usage = { prompt_tokens, completion_tokens, total_tokens }; DeepSeek adds
  // cache hit/miss counts and OpenRouter can add a real `cost`.
  const usage = trackUsage((meta && meta.provider) || 'openrouter', json, model, meta);
  const text = (json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content) || '';
  if (rawText) return { text: text.trim(), usage };
  return { data: parseJSON(text), usage };
}

// ── Provider dispatch — one place that knows every model. `raw`=true returns
// {text}; otherwise {data} (parsed JSON). `pdf` overrides the resume PDF. ──
// `feature` names which part of the extension is spending the tokens. It is
// carried down to the provider functions rather than inferred, because
// handleAnalyzeJob serves both single-job scoring and the batch scan.
async function callProvider(provider, profile, system, user, raw = false, pdf, feature = 'unknown') {
  const p = provider || 'gemini';
  // Resume content per the switch (see resolveResumeContent).
  const hasSlot = s => typeof s === 'string' && s.includes(RESUME_SLOT);
  let pdfB = null;
  if (hasSlot(system) || hasSlot(user) || pdf === undefined || (typeof pdf === 'string' && pdf)) {
    const content = await resolveResumeContent(p, profile, pdf);
    const block = content.text ? `\n=== RESUME TEXT ===\n${content.text}` : '';
    if (hasSlot(system)) system = system.split(RESUME_SLOT).join(block);
    if (hasSlot(user)) user = user.split(RESUME_SLOT).join(block);
    pdfB = content.pdf;
  }
  const meta = { feature, provider: p };
  const need = (k, name) => { if (!profile[k]) throw new Error(`No ${name} API key — set it in ⚙️ Settings.`); };
  if (p === 'claudecode') return callClaudeCode(system, user, raw, meta);
  if (p === 'claude')     { need('apiKey', 'Claude');       return callClaude(profile.apiKey, system, user, pdfB, raw, meta); }
  if (p === 'groq')       { need('groqKey', 'Groq');        return callGroq(profile.groqKey, system, user, raw, meta); }
  if (p === 'cerebras')   { need('cerebrasKey', 'Cerebras'); return callOpenAICompat('https://api.cerebras.ai/v1/chat/completions', profile.cerebrasKey, profile.cerebrasModel || 'gpt-oss-120b', null, system, user, raw, meta); }
  if (p === 'openrouter') { need('openrouterKey', 'OpenRouter'); return callOpenAICompat('https://openrouter.ai/api/v1/chat/completions', profile.openrouterKey, profile.openrouterModel || 'meta-llama/llama-3.3-70b-instruct:free', { 'HTTP-Referer': 'https://ai-job-filler.local', 'X-Title': 'AI Job Application Filler' }, system, user, raw, meta); }
  if (p === 'deepseek')   { need('deepseekKey', 'DeepSeek'); return callOpenAICompat('https://api.deepseek.com/chat/completions', profile.deepseekKey, profile.deepseekModel || 'deepseek-chat', null, system, user, raw, meta); }
  need('geminiKey', 'Gemini');
  return callGemini(profile.geminiKey, system, user, pdfB, raw, meta);
}

// ── Claude Code (the person's Claude plan; JobBrowser only) ──────────────────
// No API key: JobBrowser runs the person's own signed-in Claude Code and returns
// its answer (chrome.jobbrowser.claudeCode). In Chrome there is no such bridge.
async function callClaudeCode(system, user, rawText = false, meta) {
  const bridge = typeof chrome !== 'undefined' && chrome.jobbrowser && chrome.jobbrowser.claudeCode;
  if (!bridge) throw new Error('"Claude Code (your Pro plan)" works only inside the JobBrowser app. Pick another AI in ⚙️ Settings.');
  const text = await chrome.jobbrowser.claudeCode({ system, user });
  const usage = trackUsage('claudecode', { usage: {} }, 'claude-code', meta);
  if (rawText) return { text: String(text).trim(), usage };
  return { data: parseJSON(text), usage };
}

// ── Claude (Anthropic) ────────────────────────────────────────────────────────
async function callClaude(apiKey, system, user, pdfBase64 = null, rawText = false, meta) {
  // Build content — attach PDF if available
  const content = [];
  if (pdfBase64) {
    content.push({
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: pdfBase64 }
    });
  }
  content.push({ type: 'text', text: user });

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 4096,
      system,
      messages: [{ role: 'user', content }]
    })
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `Claude API error ${res.status}`);
  }

  const json = await res.json();
  // json.usage = { input_tokens, output_tokens } plus cache_creation/cache_read,
  // which are billed as input. json.model echoes the resolved snapshot id.
  const usage = trackUsage('claude', json, 'claude-haiku-4-5-20251001', meta);
  const text = json.content?.[0]?.text || '';
  if (rawText) return { text, usage };
  return { data: parseJSON(text), usage };
}

// ── Groq ─────────────────────────────────────────────────────────────────────
async function callGroq(apiKey, system, user, rawText = false, meta) {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      messages: [
        { role: 'system', content: system },
        { role: 'user',   content: user   }
      ],
      max_tokens: 4096,
      temperature: 0.2
    })
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `Groq API error ${res.status}`);
  }

  const json = await res.json();
  // OpenAI-shaped: json.usage = { prompt_tokens, completion_tokens, total_tokens }.
  // Logged before the empty-response check below, since an empty completion is
  // still a billed call.
  const usage = trackUsage('groq', json, 'llama-3.3-70b-versatile', meta);
  const text = json.choices?.[0]?.message?.content || '';
  if (!text) throw new Error('Groq returned an empty response. Please try again.');
  if (rawText) return { text, usage };
  return { data: parseJSON(text), usage };
}

// ── Google Gemini ─────────────────────────────────────────────────────────────
async function callGemini(apiKey, system, user, pdfBase64 = null, rawText = false, meta) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent?key=${apiKey}`;

  // Build parts — attach PDF if available
  const parts = [];
  if (pdfBase64) {
    parts.push({ inline_data: { mime_type: 'application/pdf', data: pdfBase64 } });
  }
  parts.push({ text: user });

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts }],
      generationConfig: { maxOutputTokens: 4096, temperature: 0.2 }
    })
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `Gemini API error ${res.status}`);
  }

  const json = await res.json();
  // Gemini uses a different container AND different field names:
  // json.usageMetadata = { promptTokenCount, candidatesTokenCount, totalTokenCount },
  // plus thoughtsTokenCount when the model emits reasoning. Model id is modelVersion.
  const usage = trackUsage('gemini', json, 'gemini-2.5-flash-lite', meta);
  const text = json.candidates?.[0]?.content?.parts?.[0]?.text || '';
  if (!text) throw new Error('Gemini returned an empty response. Please try again.');
  if (rawText) return { text, usage };
  return { data: parseJSON(text), usage };
}
