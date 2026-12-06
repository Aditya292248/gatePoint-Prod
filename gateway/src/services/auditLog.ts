import { Request } from "express";
import { prisma } from "../prisma.js";

export type AuditEventType =
  | "agent.create.success"
  | "agent.create.failure"
  | "agent.delete.success"
  | "agent.delete.failure"
  | "agent.grant.created"
  | "agent.grant.revoked"
  | "rate_limit.exceeded"
  | "signup.refused"
  | "signup.invitation.created"
  | "signup.invitation.revoked"
  | "tenant.create"
  | "tenant.auth.success"
  | "tenant.auth.failure"
  | "portal.pat.issued"
  | "portal.pat.revoked"
  | "policy.submit.success"
  | "policy.submit.failure"
  | "policy.evaluate.deny"
  | "policy.evaluate.require_approval"
  | "root_token.used"
  | "root_token.denied"
  | "connection.connected"
  | "connection.revoked"
  | "connector.action.rejected"
  | "connector.action.denied"
  | "connector.action.approval_requested"
  | "connector.action.succeeded"
  | "connector.action.failed"
  | "oauth.client.registered"
  | "oauth.authorization.approved"
  | "oauth.authorization.denied"
  | "oauth.token_family.revoked"
  | "slack.installed"
  | "slack.channel_set"
  | "slack.uninstalled"
  | "provider_settings.updated"
  | "provider_settings.cleared"
  | "decision_log.checkpoint_exported"
  | "audit_log.read"
  | "audit_log.cursor_rejected"
  | "demo.invitation.created"
  | "demo.invitation.redeemed"
  | "demo.invitation.retired";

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

/**
 * Logs an audit event asynchronously without blocking the response
 * Never logs sensitive data like private keys or passwords
 */
export async function logAuditEvent(
  eventType: AuditEventType,
  data: AuditEventData,
  context: AuditLogContext,
): Promise<void> {
  try {
    // Sanitize metadata to remove sensitive information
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
    // Log audit failures to console but don't throw - audit logging should never break the main flow
    console.error("Failed to log audit event:", {
      eventType,
      error: error instanceof Error ? error.message : String(error),
      timestamp: new Date().toISOString(),
    });
  }
}

/**
 * Extracts audit context from Express request
 */
export function extractAuditContext(req: Request): AuditLogContext {
  return {
    ipAddress: req.ip || req.connection.remoteAddress || req.socket.remoteAddress,
    userAgent: req.get("User-Agent") || req.get("user-agent"),
  };
}

/**
 * Sanitizes metadata to remove sensitive information
 */
function sanitizeMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(metadata)) {
    // Skip sensitive fields
    if (isSensitiveField(key)) {
      continue;
    }

    // Recursively sanitize nested objects
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      sanitized[key] = sanitizeMetadata(value as Record<string, unknown>);
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

/**
 * Checks if a field name indicates sensitive data
 */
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

/**
 * Logs audit event asynchronously (fire and forget)
 * Use this for non-critical audit events to avoid blocking responses
 */
export function logAuditEventAsync(eventType: AuditEventType, data: AuditEventData, context: AuditLogContext): void {
  // Fire and forget - don't await
  logAuditEvent(eventType, data, context).catch((error) => {
    console.error("Async audit logging failed:", error);
  });
}

/**
 * Event type definitions for type safety
 */
export const AUDIT_EVENTS = {
  AGENT_CREATE_SUCCESS: "agent.create.success" as const,
  AGENT_CREATE_FAILURE: "agent.create.failure" as const,
  AGENT_DELETE_SUCCESS: "agent.delete.success" as const,
  AGENT_DELETE_FAILURE: "agent.delete.failure" as const,
  AGENT_GRANT_CREATED: "agent.grant.created" as const,
  AGENT_GRANT_REVOKED: "agent.grant.revoked" as const,
  RATE_LIMIT_EXCEEDED: "rate_limit.exceeded" as const,
  SIGNUP_REFUSED: "signup.refused" as const,
  SIGNUP_INVITATION_CREATED: "signup.invitation.created" as const,
  SIGNUP_INVITATION_REVOKED: "signup.invitation.revoked" as const,
  TENANT_CREATE: "tenant.create" as const,
  TENANT_AUTH_SUCCESS: "tenant.auth.success" as const,
  PORTAL_PAT_ISSUED: "portal.pat.issued" as const,
  PORTAL_PAT_REVOKED: "portal.pat.revoked" as const,
  POLICY_SUBMIT_SUCCESS: "policy.submit.success" as const,
  POLICY_SUBMIT_FAILURE: "policy.submit.failure" as const,
  POLICY_EVALUATE_DENY: "policy.evaluate.deny" as const,
  POLICY_EVALUATE_REQUIRE_APPROVAL: "policy.evaluate.require_approval" as const,
  ROOT_TOKEN_USED: "root_token.used" as const,
  ROOT_TOKEN_DENIED: "root_token.denied" as const,
  CONNECTION_CONNECTED: "connection.connected" as const,
  CONNECTION_REVOKED: "connection.revoked" as const,
  CONNECTOR_ACTION_REJECTED: "connector.action.rejected" as const,
  CONNECTOR_ACTION_DENIED: "connector.action.denied" as const,
  CONNECTOR_ACTION_APPROVAL_REQUESTED: "connector.action.approval_requested" as const,
  CONNECTOR_ACTION_SUCCEEDED: "connector.action.succeeded" as const,
  CONNECTOR_ACTION_FAILED: "connector.action.failed" as const,
  OAUTH_CLIENT_REGISTERED: "oauth.client.registered" as const,
  OAUTH_AUTHORIZATION_APPROVED: "oauth.authorization.approved" as const,
  OAUTH_AUTHORIZATION_DENIED: "oauth.authorization.denied" as const,
  OAUTH_TOKEN_FAMILY_REVOKED: "oauth.token_family.revoked" as const,
  SLACK_INSTALLED: "slack.installed" as const,
  SLACK_CHANNEL_SET: "slack.channel_set" as const,
  SLACK_UNINSTALLED: "slack.uninstalled" as const,
  PROVIDER_SETTINGS_UPDATED: "provider_settings.updated" as const,
  PROVIDER_SETTINGS_CLEARED: "provider_settings.cleared" as const,
  DECISION_LOG_CHECKPOINT_EXPORTED: "decision_log.checkpoint_exported" as const,
  AUDIT_LOG_READ: "audit_log.read" as const,
  AUDIT_LOG_CURSOR_REJECTED: "audit_log.cursor_rejected" as const,
  DEMO_INVITATION_CREATED: "demo.invitation.created" as const,
  DEMO_INVITATION_REDEEMED: "demo.invitation.redeemed" as const,
  DEMO_INVITATION_RETIRED: "demo.invitation.retired" as const,
} as const;
