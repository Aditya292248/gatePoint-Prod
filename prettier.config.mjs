// Settings match the existing code to keep the reformat small: 2-space indent,
// semicolons, 120 columns. gateway/ and partner-sdk/ use double quotes;
// web-ui/ and the scaffolder use single quotes.
/** @type {import("prettier").Config} */
export default {
  printWidth: 120,
  overrides: [
    {
      files: ["web-ui/**", "create-agent-gateway-app/**"],
      options: { singleQuote: true },
    },
  ],
};
