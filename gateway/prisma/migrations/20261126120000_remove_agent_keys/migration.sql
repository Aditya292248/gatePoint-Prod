-- Drop the tables of the removed signed-agent SDK API: the agents' Ed25519 public keys
-- (AgentKey), the /v1/auth/challenge nonces (Nonce) and the signed-request replay guard
-- (RequestNonce). Agents connect over MCP with OAuth or a gp_agt_ grant token instead.

-- DropForeignKey
ALTER TABLE "AgentKey" DROP CONSTRAINT "AgentKey_agentId_fkey";

-- DropForeignKey
ALTER TABLE "Nonce" DROP CONSTRAINT "Nonce_tenantId_fkey";

-- DropForeignKey
ALTER TABLE "Nonce" DROP CONSTRAINT "Nonce_agentId_fkey";

-- DropForeignKey
ALTER TABLE "RequestNonce" DROP CONSTRAINT "RequestNonce_tenantId_fkey";

-- DropForeignKey
ALTER TABLE "RequestNonce" DROP CONSTRAINT "RequestNonce_agentId_fkey";

-- DropTable
DROP TABLE "AgentKey";

-- DropTable
DROP TABLE "Nonce";

-- DropTable
DROP TABLE "RequestNonce";
