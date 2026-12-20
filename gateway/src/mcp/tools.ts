// Which connector actions an MCP caller sees as tools, and how each is described.
//
// tools/list is a convenience for the model, not the enforcement point: a hidden tool can still
// be called by name, and executeAction then denies it (policy) or refuses it (no connection).
//
// The list does not depend on which accounts the user has connected yet: MCP clients such as
// claude.ai fetch tools/list once, when the connector is added, and keep that list. A user who adds
// Gatepoint to Claude before connecting GitHub must still get the GitHub tools; calling one before
// connecting answers connection_required (executeAction) with where to connect.
import { actionInputSchema, mcpToolName, type AnyActionDefinition, type RiskTier } from "@gatepoint/connectors";
import { summarizeRequestPolicies, type RequestPolicySummary } from "@gatepoint/policy";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { ConnectionStatus } from "@prisma/client";

import { connectionServesAction } from "../connections/match";
import { connectAvailable } from "../connections/providers";
import { connectorRegistry } from "../pipeline/connectors";
import { loadAgentPolicies } from "../policies/load";
import { prisma } from "../prisma";
import type { McpAuthContext } from "./auth";
import { toolOutputSchema } from "./outputSchema";

const ALL_ACTIONS: readonly AnyActionDefinition[] = connectorRegistry.actions;

/** The action id ("gmail.forward") for an MCP tool name ("gmail_forward"), if there is one. */
export function actionIdForTool(toolName: string): string | undefined {
  return ALL_ACTIONS.find((action) => mcpToolName(action) === toolName)?.id;
}

/** MCP tool annotations from the risk tier, so clients show the right confirmation UI. */
export function annotationsForRiskTier(riskTier: RiskTier): { readOnlyHint: boolean; destructiveHint: boolean } {
  return { readOnlyHint: riskTier === "READ", destructiveHint: riskTier === "DESTRUCTIVE" };
}

// Manifest descriptions name other actions by id ("use gmail.get_message"); the model only knows
// tool names.
function withToolNames(text: string): string {
  return ALL_ACTIONS.reduce((result, action) => result.split(action.id).join(mcpToolName(action)), text);
}

function toTool(action: AnyActionDefinition, policy: RequestPolicySummary): Tool {
  const approvalNote =
    policy.defaultEffect === "require_approval"
      ? " Gatepoint asks the user to approve this before it runs, so the call may return approval_pending."
      : "";
  return {
    name: mcpToolName(action),
    title: action.title,
    description: `${withToolNames(action.description)}${approvalNote}`,
    inputSchema: actionInputSchema(action) as Tool["inputSchema"],
    outputSchema: toolOutputSchema(action) as Tool["outputSchema"],
    annotations: { title: action.title, ...annotationsForRiskTier(action.riskTier), openWorldHint: true },
  };
}

export interface ActionAvailability {
  action: AnyActionDefinition;
  policy: RequestPolicySummary;
  /** The user has an ACTIVE connection with every scope the action needs. */
  connected: boolean;
}

/**
 * Every connector action the agent's connector policies do not hard-block (a Block default
 * with no rule that could allow or ask, or no policy at all), with whether the user's ACTIVE
 * connections cover its scopes. Also used by the OAuth consent screen, before the agent exists
 * (pass an agentId no policy names, so only tenant-wide policies apply), which also asks for
 * the hard-blocked actions (`includeHardBlocked`) so it can say what the client can't do.
 */
export async function availableActionsFor(
  subject: Pick<McpAuthContext, "tenantId" | "agentId" | "userId">,
  options: { includeHardBlocked?: boolean } = {},
): Promise<ActionAvailability[]> {
  const [connections, policies] = await Promise.all([
    prisma.connection.findMany({
      where: { tenantId: subject.tenantId, userId: subject.userId, status: ConnectionStatus.ACTIVE },
      select: { connectorId: true, grantedScopes: true },
    }),
    loadAgentPolicies(subject.tenantId, subject.agentId, subject.userId),
  ]);

  return ALL_ACTIONS.flatMap((action) => {
    const policy = summarizeRequestPolicies(policies, {
      tenantId: subject.tenantId,
      agentId: subject.agentId,
      userId: subject.userId,
      toolId: action.id,
    });
    if (policy.hardBlocked && !options.includeHardBlocked) return [];
    const connected = connections.some((connection) => connectionServesAction(connection, action));
    return [{ action, policy, connected }];
  });
}

/** This gateway can run the connect flow of the action's provider, so the user can connect it. */
function connectable(action: AnyActionDefinition): boolean {
  const provider = connectorRegistry.connector(action.connectorId)?.manifest.connect?.provider;
  return provider !== undefined && connectAvailable(provider);
}

/**
 * The tools for this caller: actions that the agent's connector policies do not hard-block, and
 * that the user can use now (an ACTIVE connection grants every scope) or can connect for on this
 * gateway (its provider is configured), whatever they have connected so far. A provider nobody
 * configured stays out of the list unless the user already holds a connection for it.
 */
export async function listToolsFor(auth: McpAuthContext): Promise<Tool[]> {
  const actions = await availableActionsFor(auth);
  return actions
    .filter(({ action, connected }) => connected || connectable(action))
    .map(({ action, policy }) => toTool(action, policy));
}
