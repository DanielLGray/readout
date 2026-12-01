// The app's scripts share one global scope (index.html loads them in order), so run.mjs lints them as one
// file, bundle.js: a name defined in one script and used in another is fine; a name defined nowhere is an error.
import globals from "globals";
export default [
  { files: ["bundle.js"], languageOptions: { ecmaVersion: 2024, sourceType: "script", globals: { ...globals.browser } },
    rules: { "no-undef": "error", "no-unused-vars": ["warn", { args: "none", caughtErrors: "none", varsIgnorePattern: "^_" }],
      "no-redeclare": "error", "no-dupe-keys": "error", "no-unreachable": "error", "no-self-assign": "error",
      "no-dupe-else-if": "error", "no-duplicate-case": "error", "no-cond-assign": "warn", "no-constant-condition": "warn",
      "use-isnan": "error", "valid-typeof": "error", "no-unsafe-negation": "error", "no-sparse-arrays": "warn",
      "no-loss-of-precision": "error", "no-shadow-restricted-names": "error", "no-unsafe-optional-chaining": "error",
      "no-self-compare": "error", "no-unmodified-loop-condition": "warn", "array-callback-return": "warn",
      "no-template-curly-in-string": "error", "no-unreachable-loop": "error", "no-constant-binary-expression": "error",
      "no-implied-eval": "error", "no-new-func": "error", "no-throw-literal": "error", "default-case-last": "error" } },
  { files: ["sw.js"], languageOptions: { ecmaVersion: 2024, sourceType: "script", globals: { ...globals.serviceworker } },
    rules: { "no-undef": "error", "no-unused-vars": "warn" } },
];
