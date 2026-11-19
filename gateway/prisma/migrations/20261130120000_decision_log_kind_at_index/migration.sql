-- Home counts the last 24 hours of "policy.decided" entries per tenant (routes/dashboard/home.ts).
CREATE INDEX "DecisionLog_tenantId_kind_at_idx" ON "DecisionLog"("tenantId", "kind", "at");
