// Settings match the existing code to keep the reformat small: 2-space indent,
// semicolons, 120 columns. Code outside web-ui/ uses double quotes; web-ui/ uses
// single quotes.
/** @type {import("prettier").Config} */
export default {
  printWidth: 120,
  overrides: [
    {
      files: ["web-ui/**"],
      options: { singleQuote: true },
    },
  ],
};
