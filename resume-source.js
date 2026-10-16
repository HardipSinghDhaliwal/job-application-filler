// resume-source.js — the "Resume source" switch: LaTeX source | Uploaded PDF.
//
// One setting, `resumeSource`, decides which resume the extension uses for
// everything: what gets uploaded and attached, what tailoring starts from,
// and what every AI feature reads. The same switch is mounted in Settings and
// in the popup's Tailor section; both copies follow chrome.storage changes,
// so flipping one updates the other. Needs resume-check.js (resumeSourceOf).

(() => {
  if (globalThis.JafResumeSource) return;

  const KEYS = ['resumeSource', 'baseResumeTex', 'pdfBase64'];
  const OPTIONS = [
    { mode: 'tex', label: 'LaTeX source', missing: 'Paste your LaTeX source in Settings first.' },
    { mode: 'pdf', label: 'Uploaded PDF', missing: 'Upload a resume PDF in Settings first.' }
  ];
  const HINT = {
    tex: 'Everything uses your LaTeX source: uploads, emails, tailoring and every AI feature.',
    pdf: 'Everything uses your uploaded PDF: uploads, emails, tailoring (the AI picks the layout) and every AI feature.',
    none: 'Save your LaTeX source or upload a resume PDF in Settings.'
  };

  function injectStyle() {
    if (document.getElementById('jaf-source-switch-style')) return;
    const style = document.createElement('style');
    style.id = 'jaf-source-switch-style';
    style.textContent = `
      .jaf-source { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
      .jaf-source-label { font-size: var(--text-xs, 11px); font-weight: 600; color: var(--ink-secondary, #6b7280); }
      .jaf-source-seg { display: inline-flex; border: 1px solid var(--hairline, rgba(0,0,0,.1)); border-radius: var(--r-sm, 6px); overflow: hidden; background: var(--surface, #fff); }
      .jaf-source-seg button { appearance: none; border: 0; margin: 0; padding: 4px 10px; font: inherit; font-size: var(--text-xs, 11px); font-weight: 600; background: transparent; color: var(--ink, #1a1a1a); cursor: pointer; }
      .jaf-source-seg button + button { border-left: 1px solid var(--hairline, rgba(0,0,0,.1)); }
      .jaf-source-seg button[aria-checked="true"] { background: var(--accent, #4f46e5); color: var(--accent-ink, #fff); }
      .jaf-source-seg button:disabled { opacity: .45; cursor: not-allowed; }
      .jaf-source-seg button:focus-visible { outline: 2px solid var(--accent, #4f46e5); outline-offset: -2px; }
      .jaf-source-hint { flex-basis: 100%; margin: 0; font-size: var(--text-xs, 11px); color: var(--ink-secondary, #6b7280); }
    `;
    document.head.appendChild(style);
  }

  function mount(root) {
    if (!root || root.dataset.jafSourceMounted) return;
    root.dataset.jafSourceMounted = '1';
    injectStyle();
    root.classList.add('jaf-source');

    const label = document.createElement('span');
    label.className = 'jaf-source-label';
    label.textContent = 'Resume source';
    label.id = 'jafSourceLabel-' + Math.random().toString(36).slice(2, 8);

    const seg = document.createElement('div');
    seg.className = 'jaf-source-seg';
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-labelledby', label.id);

    const buttons = OPTIONS.map(o => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.mode = o.mode;
      b.setAttribute('role', 'radio');
      b.textContent = o.label;
      b.addEventListener('click', () => choose(o.mode));
      seg.appendChild(b);
      return b;
    });

    const hint = document.createElement('p');
    hint.className = 'jaf-source-hint';
    hint.setAttribute('aria-live', 'polite');

    root.replaceChildren(label, seg, hint);

    async function choose(mode) {
      const b = buttons.find(x => x.dataset.mode === mode);
      if (!b || b.disabled) return;
      // JafStorage.set queues the setting for cloud sync.
      if (globalThis.JafStorage) await JafStorage.set({ resumeSource: mode });
      else await chrome.storage.local.set({ resumeSource: mode });
      render();
    }

    async function render() {
      const st = await chrome.storage.local.get(KEYS);
      const mode = JafCheck.resumeSourceOf(st);
      const has = { tex: !!String(st.baseResumeTex || '').trim(), pdf: !!st.pdfBase64 };
      for (const b of buttons) {
        const o = OPTIONS.find(x => x.mode === b.dataset.mode);
        b.disabled = !has[o.mode];
        b.title = has[o.mode] ? '' : o.missing;
        b.setAttribute('aria-checked', String(mode === o.mode));
        b.tabIndex = mode === o.mode || (mode === 'none' && o.mode === 'tex') ? 0 : -1;
      }
      hint.textContent = HINT[mode];
      root.dataset.mode = mode;
    }

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && KEYS.some(k => k in changes)) render();
    });
    render();
    return { render };
  }

  globalThis.JafResumeSource = { mount };
})();
