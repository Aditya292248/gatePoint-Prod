// Builds the router app.ts mounts after the shared middleware. Each module below owns
// one group of URLs (see README.md). Express matches routes in registration order, so
// keep this order; routes/routeTable.test.ts snapshots the resulting route table.
import express from "express";

import { portalRoutes } from "./portal";
import { portalEmailRoutes } from "./portalEmail";
import { portalGoogleRoutes } from "./portalGoogle";
import { portalInviteRoutes } from "./portalInvites";
import { tenantRoutes } from "./tenants";
import { dashboardTenantRoutes } from "./dashboard/tenant";
import { dashboardPatRoutes } from "./dashboard/pats";
import { dashboardAgentRoutes } from "./dashboard/agents";
import { dashboardAgentGrantRoutes } from "./dashboard/agentGrants";
import { dashboardToolCallRoutes } from "./dashboard/toolCalls";
import { dashboardApprovalRoutes } from "./dashboard/approvals";
import { dashboardPolicyRoutes } from "./dashboard/policies";
import { dashboardRuleRoutes } from "./dashboard/rules";
import { dashboardConnectionRoutes } from "./dashboard/connections";
import { dashboardConnectAttemptRoutes } from "./dashboard/connectAttempts";
import { dashboardSlackRoutes } from "./dashboard/slack";
import { dashboardAuditRoutes } from "./dashboard/audit";
import { dashboardLogRoutes } from "./dashboard/logs";
import { dashboardOnboardingRoutes } from "./dashboard/onboarding";
import { dashboardMemberRoutes } from "./dashboard/members";
import { dashboardPeopleRoutes } from "./dashboard/people";
import { oauth2ConnectionRoutes } from "./connections/oauth2";
import { githubConnectionRoutes } from "./connections/github";
import { oauthConsentRoutes } from "./oauth/consent";
import { auditRoutes } from "./audit";
import { demoRoutes } from "./demo";
import { adminProviderRoutes } from "./admin/providers";

const router = express.Router();

router.use(portalRoutes);
router.use(portalEmailRoutes);
router.use(portalGoogleRoutes);
router.use(portalInviteRoutes);
router.use(tenantRoutes);
router.use(dashboardTenantRoutes);
router.use(dashboardPatRoutes);
router.use(dashboardAgentRoutes);
router.use(dashboardAgentGrantRoutes);
router.use(dashboardToolCallRoutes);
router.use(dashboardApprovalRoutes);
router.use(dashboardPolicyRoutes);
router.use(dashboardRuleRoutes);
router.use(dashboardConnectionRoutes);
router.use(dashboardConnectAttemptRoutes);
router.use(dashboardSlackRoutes);
router.use(dashboardAuditRoutes);
router.use(dashboardLogRoutes);
router.use(dashboardOnboardingRoutes);
router.use(dashboardMemberRoutes);
router.use(dashboardPeopleRoutes);
router.use(oauth2ConnectionRoutes);
router.use(githubConnectionRoutes);
router.use(oauthConsentRoutes);
router.use(auditRoutes);
router.use(demoRoutes);
router.use(adminProviderRoutes);

export { router as gatewayRoutes };
