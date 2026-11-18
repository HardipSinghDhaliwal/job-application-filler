// history.js — the one writer of tailoredHistory (past tailored versions).
//
// Loadable from both worlds, like resume-check.js:
//   service worker  →  importScripts('history.js')   (Smart Apply)
//   extension pages →  <script src="history.js"></script>   (side panel)
//
// One rule for both writers: one entry per tailoring run. A run is one Tailor
// click (the side panel) or one Smart Apply. Saving the same run again — the
// panel saves on every Fill / Upload / Email that uses the result — updates
// its entry instead of adding a duplicate. Newest first, capped at 50.
// Writes go through JafStorage, so the entry is queued for encrypted sync.

(() => {
  if (globalThis.JafHistory) return;

  const CAP = 50;

  // Unique across devices too: the id becomes the synced row name.
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const runKey = (h) => [h.runId || '', h.company || '', h.jobTitle || '', h.instructionsHash || ''].join('\u0001');

  // entry: { runId, company, jobTitle, scoreBefore, scoreAfter, resumeText,
  //          coverLetter, instructions, instructionsHash }
  async function addHistoryEntry(entry) {
    const read = globalThis.JafStorage ? JafStorage.get('tailoredHistory') : chrome.storage.local.get('tailoredHistory');
    const stored = (await read).tailoredHistory;
    let hist = Array.isArray(stored) ? stored.slice() : [];
    const full = {
      ...entry,
      id: entry.id || newId(),
      date: entry.date || new Date().toISOString().slice(0, 10)
    };
    if (full.runId) {
      const i = hist.findIndex(h => runKey(h) === runKey(full));
      if (i !== -1) { full.id = hist[i].id; hist.splice(i, 1); }
    }
    hist.unshift(full);
    if (hist.length > CAP) hist = hist.slice(0, CAP);
    const patch = { tailoredHistory: hist };
    await (globalThis.JafStorage ? JafStorage.set(patch) : chrome.storage.local.set(patch));
    return full;
  }

  globalThis.JafHistory = { addHistoryEntry, newId, CAP };
  if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.JafHistory;
})();
