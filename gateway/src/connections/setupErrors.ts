// OAuth errors that mean the provider's app is set up wrong, not that the person did something wrong:
// the callback URL Gatepoint sent is not registered there, or the client id or secret is not the
// app's. Providers name them in the callback's ?error= or in the token endpoint's answer, with RFC
// 6749 codes or their own. The callback turns them into one code each, so the web UI can show the fix
// (register this URL, edit the setup) instead of "try again", whatever the provider.

export type SetupErrorCode = "redirect_uri_mismatch" | "invalid_client";

const SETUP_ERRORS: Readonly<Record<string, SetupErrorCode>> = {
  // GitHub, and Google's token endpoint.
  redirect_uri_mismatch: "redirect_uri_mismatch",
  invalid_redirect_uri: "redirect_uri_mismatch",
  // RFC 6749 §5.2 and §4.1.2.1.
  invalid_client: "invalid_client",
  unauthorized_client: "invalid_client",
  // GitHub's token endpoint, for a wrong client secret.
  incorrect_client_credentials: "invalid_client",
};

/** The setup error an OAuth error code means, if it is one. */
export function setupErrorOf(oauthError: string | undefined): SetupErrorCode | undefined {
  return oauthError && Object.prototype.hasOwnProperty.call(SETUP_ERRORS, oauthError)
    ? SETUP_ERRORS[oauthError]
    : undefined;
}
