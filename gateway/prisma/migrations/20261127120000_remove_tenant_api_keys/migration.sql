-- Drop the tenant API keys. Nothing authenticates with them since the signed-agent SDK was
-- removed: agents connect over MCP with OAuth or a gp_agt_ grant token, and scripts use a
-- personal access token.

-- DropForeignKey
ALTER TABLE "TenantApiKey" DROP CONSTRAINT "TenantApiKey_tenantId_fkey";

-- DropTable
DROP TABLE "TenantApiKey";
