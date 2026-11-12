-- Where "Connect Gmail" sends the browser back to in the web app (a same-origin relative path,
-- validated when the flow starts), e.g. the MCP consent screen. NULL means the Connections page.
ALTER TABLE "OAuthState" ADD COLUMN "returnPath" TEXT;
