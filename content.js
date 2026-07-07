// Content script — Easy Apply detection + automation helper.
// Main form-fill logic still runs via chrome.scripting.executeScript from popup.js.

(function () {
  'use strict';

  // ── Easy Apply detection ──────────────────────────────────────────────────
  // LinkedIn Easy Apply selectors (multiple fallbacks — LinkedIn changes these)
  const LINKEDIN_SELECTORS = [
    'button[aria-label*="Easy Apply"]',
    '.jobs-apply-button--top-card',
    '.jobs-s-apply button',
    '[data-control-name="jobdetails_topcard_inapply"]',
    'button.artdeco-button--primary[aria-label*="Apply"]'
  ];

  // Indeed Easy Apply selectors
  const INDEED_SELECTORS = [
    '#indeedApplyButton',
    '[data-testid="indeedApplyButton"]',
    '.indeed-apply-button',
    'button[data-indeed-apply-widget]'
  ];

  function detectEasyApply() {
    for (const sel of LINKEDIN_SELECTORS) {
      if (document.querySelector(sel)) return { type: 'linkedin', selector: sel };
    }
    for (const sel of INDEED_SELECTORS) {
      if (document.querySelector(sel)) return { type: 'indeed', selector: sel };
    }
    return null;
  }

  // Notify popup about Easy Apply availability
  function notifyPopup() {
    const result = detectEasyApply();
    if (result) {
      chrome.runtime.sendMessage({ type: 'EASY_APPLY_DETECTED', platform: result.type });
    }
  }

  // Run detection after page settles
  setTimeout(notifyPopup, 1500);

  // Re-run on URL changes (LinkedIn is a SPA)
  let lastUrl = location.href;
  new MutationObserver(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      setTimeout(notifyPopup, 1500);
    }
  }).observe(document.body, { subtree: true, childList: true });

  // ── Easy Apply automation ─────────────────────────────────────────────────
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'START_EASY_APPLY') {
      startEasyApply().then(sendResponse).catch(e => sendResponse({ error: e.message }));
      return true;
    }
    if (msg.type === 'EASY_APPLY_SUBMIT') {
      submitEasyApply().then(sendResponse).catch(e => sendResponse({ error: e.message }));
      return true;
    }
  });

  async function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

  function findButton(labels) {
    const btns = Array.from(document.querySelectorAll('button'));
    for (const label of labels) {
      const btn = btns.find(b => b.textContent.trim().toLowerCase().includes(label.toLowerCase())
        || (b.getAttribute('aria-label') || '').toLowerCase().includes(label.toLowerCase()));
      if (btn && btn.offsetParent !== null) return btn;
    }
    return null;
  }

  async function startEasyApply() {
    // Step 1: Click the Easy Apply button
    const detect = detectEasyApply();
    if (!detect) return { error: 'No Easy Apply button found on this page.' };

    const applyBtn = document.querySelector(detect.selector);
    if (!applyBtn) return { error: 'Apply button disappeared. Please try again.' };

    applyBtn.click();
    await wait(1500);

    // Step 2: Walk through multi-step form
    let step = 0;
    const MAX_STEPS = 10;

    while (step < MAX_STEPS) {
      step++;

      // Check if we're at the final review/submit step
      const submitBtn = findButton(['Submit application', 'Submit Application', 'Submit']);
      if (submitBtn && submitBtn.offsetParent !== null) {
        // We're at the final step — signal popup to show confirmation
        return { status: 'ready_to_submit', step };
      }

      // Check for "Next" / "Continue" / "Review" buttons
      const nextBtn = findButton(['Next', 'Continue', 'Review your application', 'Review']);
      if (nextBtn) {
        // Collect and fill fields on the current step
        const filled = await fillCurrentStep();
        await wait(600);
        nextBtn.click();
        await wait(1200);
        continue;
      }

      // No recognized button — we might be done or stuck
      return { status: 'ready_to_submit', step };
    }

    return { status: 'ready_to_submit', step };
  }

  async function fillCurrentStep() {
    // Trigger fill on just the currently visible fields
    // This reuses the global collectFormFields + applyFills pattern from popup.js
    // via a message back to the popup
    return new Promise(resolve => {
      chrome.runtime.sendMessage({ type: 'EASY_APPLY_FILL_STEP' }, resolve);
    });
  }

  async function submitEasyApply() {
    const submitBtn = findButton(['Submit application', 'Submit Application', 'Submit']);
    if (!submitBtn) return { error: 'Submit button not found. Please submit manually.' };
    submitBtn.click();
    await wait(1500);

    // Check for success indicator
    const success = document.querySelector(
      '[data-test-modal-header],.artdeco-inline-feedback--success,.jobs-post-apply-modal,.jobs-confirmation'
    );
    return { status: success ? 'submitted' : 'submitted_check_manually' };
  }

})();
