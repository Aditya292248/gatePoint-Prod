import { describe, expect, it } from "vitest";

import { latestEnabledPolicyQuery } from "./policyUpdate";

describe("latestEnabledPolicyQuery", () => {
  it("selects by tenant and policy identifier, not by agent", () => {
    const query = latestEnabledPolicyQuery("tenant-1", "pii-guard");

    expect(query.where).toEqual({ tenantId: "tenant-1", policyIdentifier: "pii-guard", isEnabled: true });
    expect(query.where).not.toHaveProperty("agentId");
  });

  it("picks the highest version first", () => {
    expect(latestEnabledPolicyQuery("tenant-1", "pii-guard").orderBy).toEqual({ version: "desc" });
  });
});
