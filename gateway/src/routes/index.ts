// Builds the router app.ts mounts after the shared middleware. Each module below owns
// one group of URLs (see README.md). Express matches routes in registration order, so
// keep this order; routes/routeTable.test.ts snapshots the resulting route table.
import express from "express";

import { portalRoutes } from "./portal";
import { portalGoogleRoutes } from "./portalGoogle";
import { tenantRoutes } from "./tenants";
import { dashboardTenantRoutes } from "./dashboard/tenant";
import { dashboardPatRoutes } from "./dashboard/pats";
import { dashboardAgentRoutes } from "./dashboard/agents";
import { dashboardAgentGrantRoutes } from "./dashboard/agentGrants";
import { dashboardSummaryRoutes } from "./dashboard/summary";
import { dashboardToolCallRoutes } from "./dashboard/toolCalls";
import { dashboardPolicyRoutes } from "./dashboard/policies";
import { dashboardTestRoutes } from "./dashboard/tests";
import { dashboardConnectionRoutes } from "./dashboard/connections";
import { googleConnectionRoutes } from "./connections/google";
import { oauthConsentRoutes } from "./oauth/consent";
import { agentRegisterRoutes } from "./agent/register";
import { agentAuthRoutes } from "./agent/auth";
import { agentPolicyRoutes } from "./agent/policies";
import { agentCallRoutes } from "./agent/calls";
import { agentKeyRoutes } from "./agent/keys";
import { auditRoutes } from "./audit";

const router = express.Router();

router.use(portalRoutes);
router.use(portalGoogleRoutes);
router.use(tenantRoutes);
router.use(dashboardTenantRoutes);
router.use(dashboardPatRoutes);
router.use(dashboardAgentRoutes);
router.use(dashboardAgentGrantRoutes);
router.use(dashboardSummaryRoutes);
router.use(dashboardToolCallRoutes);
router.use(dashboardPolicyRoutes);
router.use(dashboardTestRoutes);
router.use(dashboardConnectionRoutes);
router.use(googleConnectionRoutes);
router.use(oauthConsentRoutes);
router.use(agentRegisterRoutes);
router.use(agentAuthRoutes);
router.use(agentPolicyRoutes);
router.use(agentCallRoutes);
router.use(agentKeyRoutes);
router.use(auditRoutes);

export { router as gatewayRoutes };
