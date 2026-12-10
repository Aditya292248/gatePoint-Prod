import { Request } from "express";
import { prisma } from "../prisma";
import { logger } from "../lib/logger";

/** tenantId of audit rows that belong to no tenant (instance-level events). */
export const SYSTEM_AUDIT_TENANT = "system";

export const AUDIT_EVENTS = {
  AGENT_CREATE_SUCCESS: "agent.create.success",
  AGENT_CREATE_FAILURE: "agent.create.failure",
  AGENT_DELETE_SUCCESS: "agent.delete.success",
  AGENT_DELETE_FAILURE: "agent.delete.failure",
  AGENT_GRANT_CREATED: "agent.grant.created",
  AGENT_GRANT_REVOKED: "agent.grant.revoked",
  RATE_LIMIT_EXCEEDED: "rate_limit.exceeded",
  SIGNUP_REFUSED: "signup.refused",
  SIGNUP_INVITATION_CREATED: "signup.invitation.created",
  SIGNUP_INVITATION_REVOKED: "signup.invitation.revoked",
  PORTAL_PAT_ISSUED: "portal.pat.issued",
  PORTAL_PAT_REVOKED: "portal.pat.revoked",
  ROOT_TOKEN_USED: "root_token.used",
  ROOT_TOKEN_DENIED: "root_token.denied",
  CONNECTION_CONNECTED: "connection.connected",
  CONNECTION_REVOKED: "connection.revoked",
  CONNECTOR_ACTION_REJECTED: "connector.action.rejected",
  CONNECTOR_ACTION_DENIED: "connector.action.denied",
  CONNECTOR_ACTION_APPROVAL_REQUESTED: "connector.action.approval_requested",
  CONNECTOR_ACTION_SUCCEEDED: "connector.action.succeeded",
  CONNECTOR_ACTION_FAILED: "connector.action.failed",
  OAUTH_CLIENT_REGISTERED: "oauth.client.registered",
  OAUTH_AUTHORIZATION_APPROVED: "oauth.authorization.approved",
  OAUTH_AUTHORIZATION_DENIED: "oauth.authorization.denied",
  OAUTH_TOKEN_FAMILY_REVOKED: "oauth.token_family.revoked",
  SLACK_INSTALLED: "slack.installed",
  SLACK_CHANNEL_SET: "slack.channel_set",
  SLACK_UNINSTALLED: "slack.uninstalled",
  PROVIDER_SETTINGS_UPDATED: "provider_settings.updated",
  PROVIDER_SETTINGS_CLEARED: "provider_settings.cleared",
  DECISION_LOG_CHECKPOINT_EXPORTED: "decision_log.checkpoint_exported",
  AUDIT_LOG_READ: "audit_log.read",
  AUDIT_LOG_CURSOR_REJECTED: "audit_log.cursor_rejected",
  DEMO_INVITATION_CREATED: "demo.invitation.created",
  DEMO_INVITATION_REDEEMED: "demo.invitation.redeemed",
  DEMO_INVITATION_RETIRED: "demo.invitation.retired",
} as const;

export type AuditEventType = (typeof AUDIT_EVENTS)[keyof typeof AUDIT_EVENTS];

export interface AuditEventData {
  tenantId: string;
  agentId?: string;
  userId?: string;
  success: boolean;
  errorCode?: string;
  metadata?: Record<string, unknown>;
}

export interface AuditLogContext {
  ipAddress?: string;
  userAgent?: string;
}

/** Writes one audit row, without sensitive metadata fields. Never throws. */
export async function logAuditEvent(
  eventType: AuditEventType,
  data: AuditEventData,
  context: AuditLogContext,
): Promise<void> {
  try {
    const sanitizedMetadata = data.metadata ? sanitizeMetadata(data.metadata) : null;

    await prisma.auditLog.create({
      data: {
        eventType,
        tenantId: data.tenantId,
        agentId: data.agentId,
        userId: data.userId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        success: data.success,
        errorCode: data.errorCode,
        metadata: sanitizedMetadata as any,
      },
    });
  } catch (error) {
    // Audit logging must never break the request it records.
    logger.error(
      { eventType, err: error instanceof Error ? error.message : String(error) },
      "Failed to log audit event",
    );
  }
}

export function extractAuditContext(req: Request): AuditLogContext {
  return {
    ipAddress: req.ip || req.socket.remoteAddress,
    userAgent: req.get("User-Agent"),
  };
}

function sanitizeMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(metadata)) {
    if (isSensitiveField(key)) {
      continue;
    }

    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      sanitized[key] = sanitizeMetadata(value as Record<string, unknown>);
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

function isSensitiveField(fieldName: string): boolean {
  const sensitivePatterns = [
    /password/i,
    /secret/i,
    /key/i,
    /token/i,
    /auth/i,
    /credential/i,
    /private/i,
    /hash/i,
    /salt/i,
  ];

  return sensitivePatterns.some((pattern) => pattern.test(fieldName));
}

/** logAuditEvent without awaiting it, for events that must not delay the response. */
export function logAuditEventAsync(eventType: AuditEventType, data: AuditEventData, context: AuditLogContext): void {
  logAuditEvent(eventType, data, context).catch((error) => {
    logger.error(
      { eventType, err: error instanceof Error ? error.message : String(error) },
      "Async audit logging failed",
    );
  });
}
