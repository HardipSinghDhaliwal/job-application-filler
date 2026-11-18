// ESLint (flat config). npm run lint
// The extension is classic scripts that share one global scope per page or
// worker (no bundler, no modules), so cross-file names are normal: no-undef
// and no-unused-vars would flag every one of them. Everything else from the
// recommended set applies.
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  // The Autopilot files are not loaded by the extension (see PROJECT_HANDOFF
  // File Map); they are kept as-is and not linted.
  { ignores: ['node_modules/**', 'vendor/**', 'docs/**', 'autopilot.js', 'autopilot-ui.js', 'jobright-apply.js'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
      globals: { ...globals.browser, ...globals.webextensions, ...globals.serviceworker, module: 'readonly', require: 'readonly' }
    },
    rules: {
      'no-undef': 'off',
      'no-unused-vars': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      // Control characters in regexes are deliberate here (sentinels, stripping).
      'no-control-regex': 'off',
      // Style findings in older code: reported, not failing the run.
      'no-useless-escape': 'warn',
      'no-useless-assignment': 'warn',
      'preserve-caught-error': 'warn',
      // tracker.js's own scrollTo() shadows window.scrollTo on that page on
      // purpose; redeclaring a browser built-in is not flagged.
      'no-redeclare': ['error', { builtinGlobals: false }]
    }
  },
  {
    files: ['tests/**/*.js', 'scripts/**/*.js', 'eslint.config.js'],
    languageOptions: { globals: { ...globals.node } }
  }
];
