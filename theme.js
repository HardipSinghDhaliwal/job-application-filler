// theme.js — shared dark/light theme controller for all extension pages.
// Persists the choice in chrome.storage.local ('theme': 'dark' | 'light').
// If unset, follows the OS preference. Applies a `dark` class to <html> and
// <body>, keeps every open page in sync, and drives the #themeToggle button.

// Line icons for the theme switch (constants).
const THEME_ICON_SUN = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const THEME_ICON_MOON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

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
    if (btn) { btn.innerHTML = dark ? THEME_ICON_SUN : THEME_ICON_MOON; btn.title = dark ? 'Switch to light mode' : 'Switch to dark mode'; }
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
