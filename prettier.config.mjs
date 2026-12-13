// Double quotes outside web-ui/, single quotes in web-ui/; 120 columns.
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
