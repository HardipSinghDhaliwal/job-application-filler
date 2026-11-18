// theme.js — shared dark/light theme controller for all extension pages.
// Persists the choice in chrome.storage.local ('theme': 'dark' | 'light').
// If unset, follows the OS preference. Applies a `dark` class to <html> and
// <body>, keeps every open page in sync, and drives the #themeToggle button.
(function () {
  function isDark(theme) {
    if (theme === 'dark') return true;
    if (theme === 'light') return false;
    return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }
  function apply(theme) {
    var dark = isDark(theme);
    var de = document.documentElement;
    if (de) de.classList.toggle('dark', dark);
    if (document.body) document.body.classList.toggle('dark', dark);
    var btn = document.getElementById('themeToggle');
    if (btn) { btn.textContent = dark ? '☀️' : '🌙'; btn.title = dark ? 'Switch to light mode' : 'Switch to dark mode'; }
  }
  function load(cb) {
    try { chrome.storage.local.get('theme', function (d) { cb((d && d.theme) || ''); }); }
    catch (e) { cb(''); }
  }
  // Apply as early as possible (may run before <body> exists; re-applied on load)
  load(apply);
  document.addEventListener('DOMContentLoaded', function () {
    load(apply);
    var btn = document.getElementById('themeToggle');
    if (btn) btn.addEventListener('click', function () {
      var next = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
      // JafStorage (when the page loads it) queues the setting for cloud sync.
      try {
        var write = globalThis.JafStorage ? JafStorage.set({ theme: next }) : chrome.storage.local.set({ theme: next });
        Promise.resolve(write).then(function () { apply(next); });
      }
      catch (e) { apply(next); }
    });
  });
  // Keep other open pages (popup / options / tracker / autopilot) in sync
  try {
    chrome.storage.onChanged.addListener(function (ch, area) {
      if (area === 'local' && ch.theme) apply(ch.theme.newValue);
    });
  } catch (e) {}
})();
