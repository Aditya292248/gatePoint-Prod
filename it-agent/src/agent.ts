import { randomUUID } from "crypto";
import { ConduitAgent, type ConduitAgentOptions } from "conduit";
import { type GatewayHttpRequest, type HttpToolCallData, type ToolCallResult } from "conduit";
import OpenAI from "openai";

/**
 * Extended options for the IT-Ops Agent
 * Includes all ConduitAgent options plus additional service configurations
 */
export interface ItOpsAgentOptions extends ConduitAgentOptions {
  readonly toolId?: string;
  readonly defaultWebhookUrl?: string;
  readonly openAIApiKey: string;
  readonly openAIModel?: string;
  readonly slackBotToken?: string;
  readonly jiraApiUrl?: string;
  readonly jiraApiToken?: string;
  readonly jiraEmail?: string;
  readonly gmailApiKey?: string;
}

/**
 * Supported IT-Ops automation intents
 */
export type ItOpsIntent = "incident_create" | "notify_slack" | "send_email" | "restart_service" | "aws_command";

/**
 * Result structure for IT-Ops operations
 */
export interface ItOpsRunResult {
  readonly intent: ItOpsIntent;
  readonly params: Record<string, any>;
  readonly summary: Record<string, any>;
  readonly narrative: string;
  readonly calls: Record<string, ToolCallResult<HttpToolCallData>>;
  readonly requiresApproval?: boolean;
}

/**
 * IT-Ops Agent that extends ConduitAgent with built-in automation intents
 * All external API calls go through the Conduit Gateway for policy enforcement
 */
export class ItOpsAgent {
  private readonly agent: ConduitAgent;
  private readonly openai: OpenAI;
  private readonly openAIModel: string;

  constructor(private readonly options: ItOpsAgentOptions) {
    this.agent = new ConduitAgent(options);
    this.openai = new OpenAI({ apiKey: options.openAIApiKey });
    this.openAIModel = options.openAIModel ?? "gpt-4o-mini";
  }

  /**
   * Initialize the agent and wait for it to be ready
   */
  async ready(): Promise<void> {
    await this.agent.ready();
  }

  /**
   * Reusable helper for making JSON API requests through the Conduit Gateway
   * Validates responses and handles errors consistently
   */
  private async performJsonRequest<T>(
    url: string,
    method: "GET" | "POST" | "PUT" | "DELETE" = "POST",
    payload?: Record<string, any>,
    headers: Record<string, string> = {},
    toolId?: string
  ): Promise<{ call: ToolCallResult<HttpToolCallData>; data: T }> {
    const requestId = randomUUID();
    
    // Prepare the HTTP request
    const httpRequest: GatewayHttpRequest = {
      url,
      method,
      headers: {
        "content-type": "application/json",
        ...headers,
      },
      payload: payload || null,
      timeoutMs: 60000, // 60 second timeout for external APIs
    };

    // Execute the request through the Conduit Gateway
    const call = await this.agent.http(httpRequest, {
      toolId: toolId, // Use custom tool_id if provided (for AWS commands: "aws_command")
      meta: {
        intent: "it_ops_api_call",
        request_id: requestId,
        service: this.extractServiceFromUrl(url),
      },
    });

    // Validate the response
    if (call.status !== "succeeded") {
      const statusText = call.data.response?.status_text || "Unknown error";
      const statusCode = call.data.response?.status;
      const responseBody = call.data.response?.body;
      
      // Provide more detailed error messages
      let errorMessage = `API call failed: ${statusText}`;
      if (statusCode === 401 || statusCode === 403) {
        errorMessage += ` (Unauthorized - check credentials)`;
        if (responseBody && typeof responseBody === 'object') {
          const errorDetails = (responseBody as any).errorMessages || (responseBody as any).errors;
          if (errorDetails) {
            errorMessage += ` - ${JSON.stringify(errorDetails)}`;
          }
        }
      } else if (statusCode) {
        errorMessage += ` (HTTP ${statusCode})`;
      }
      
      throw new Error(errorMessage);
    }

    const response = call.data.response;
    if (!response || response.status >= 400) {
      const errorBody = typeof response.body === 'string' ? response.body : JSON.stringify(response.body);
      throw new Error(`HTTP ${response?.status}: ${response?.status_text || "Request failed"} - ${errorBody}`);
    }

    // Parse JSON response
    let data: T;
    try {
      if (typeof response.body === "string") {
        data = JSON.parse(response.body) as T;
      } else if (typeof response.body === "object") {
        data = response.body as T;
      } else {
        throw new Error("Invalid response body format");
      }
    } catch (error) {
      throw new Error(`Failed to parse JSON response: ${error instanceof Error ? error.message : "Unknown error"}`);
    }

    return { call, data };
  }

  /**
   * Extract service name from URL for logging and policy evaluation
   */
  private extractServiceFromUrl(url: string): string {
    try {
      const urlObj = new URL(url);
      const hostname = urlObj.hostname.toLowerCase();
      
      if (hostname.includes("slack.com")) return "slack";
      if (hostname.includes("atlassian.net") || hostname.includes("jira")) return "jira";
      if (hostname.includes("gmail.googleapis.com")) return "gmail";
      if (hostname.includes("api.github.com")) return "github";
      if (hostname.includes("api.aws")) return "aws";
      
      return "external";
    } catch {
      return "unknown";
    }
  }

  /**
   * Create a Jira incident ticket
   */
  private async createJiraIncident(params: Record<string, any>): Promise<ToolCallResult<HttpToolCallData>> {
    if (!this.options.jiraApiUrl || !this.options.jiraEmail || !this.options.jiraApiToken) {
      const missing = [];
      if (!this.options.jiraApiUrl) missing.push("JIRA_API_URL");
      if (!this.options.jiraEmail) missing.push("JIRA_EMAIL");
      if (!this.options.jiraApiToken) missing.push("JIRA_API_TOKEN");
      throw new Error(`Jira configuration missing in .env: ${missing.join(", ")}`);
    }
    
    // Log Jira configuration (without sensitive data)
    console.log(`[ItOpsAgent] Creating Jira ticket with:`);
    console.log(`  - URL: ${this.options.jiraApiUrl}`);
    console.log(`  - Email: ${this.options.jiraEmail}`);
    console.log(`  - Project: ${params.project || "OPS"}`);

    const jiraUrl = `${this.options.jiraApiUrl}/rest/api/3/issue`;
    const authHeader = Buffer.from(`${this.options.jiraEmail}:${this.options.jiraApiToken}`).toString("base64");

    const payload = {
      fields: {
        project: { key: params.project || "OPS" },
        summary: params.summary || "IT Incident Report",
        description: {
          type: "doc",
          version: 1,
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: params.description || "No additional details provided"
                }
              ]
            }
          ]
        },
        issuetype: { name: params.issueType || "Task" },
        priority: { name: params.severity || "Medium" },
        labels: params.labels || ["it-ops", "automated"],
        ...(params.assignee && { assignee: { name: params.assignee } }),
        ...(params.components && { components: params.components.map((c: string) => ({ name: c })) }),
      },
    };

    const { call } = await this.performJsonRequest<{ key: string; id: string }>(
      jiraUrl,
      "POST",
      payload,
      {
        authorization: `Basic ${authHeader}`,
      }
    );

    return call;
  }

  /**
   * Send a Slack notification
   */
  private async sendSlackNotification(params: Record<string, any>): Promise<ToolCallResult<HttpToolCallData>> {
    if (!this.options.slackBotToken) {
      throw new Error("Slack configuration missing: slackBotToken");
    }

    const slackUrl = "https://slack.com/api/chat.postMessage";
    
    const payload = {
      channel: params.channel || "#it-incidents",
      text: params.text || "IT Operations Alert",
      ...(params.blocks && { blocks: params.blocks }),
      ...(params.attachments && { attachments: params.attachments }),
      ...(params.thread_ts && { thread_ts: params.thread_ts }),
    };

    const { call } = await this.performJsonRequest<{ ok: boolean; ts: string; channel: string }>(
      slackUrl,
      "POST",
      payload,
      {
        authorization: `Bearer ${this.options.slackBotToken}`,
      }
    );

    return call;
  }

  /**
   * Send an email via Gmail API
   */
  private async sendEmail(params: Record<string, any>): Promise<ToolCallResult<HttpToolCallData>> {
    if (!this.options.gmailApiKey) {
      throw new Error("Gmail configuration missing: gmailApiKey");
    }

    const gmailUrl = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
    
    // Build MIME message
    const mimeMessage = this.buildMimeMessage({
      to: params.to || "ops@company.com",
      subject: params.subject || "IT Operations Alert",
      body: params.body || "This is an automated IT operations notification.",
      from: params.from || "it-ops@company.com",
    });

    const payload = {
      raw: Buffer.from(mimeMessage).toString("base64url"),
    };

    const { call } = await this.performJsonRequest<{ id: string; threadId: string; labelIds: string[] }>(
      gmailUrl,
      "POST",
      payload,
      {
        authorization: `Bearer ${this.options.gmailApiKey}`,
      }
    );

    return call;
  }

  /**
   * Build a simple MIME message for Gmail API
   */
  private buildMimeMessage(params: { to: string; subject: string; body: string; from: string }): string {
    const boundary = `----=_Part_${randomUUID()}`;
    
    return [
      `From: ${params.from}`,
      `To: ${params.to}`,
      `Subject: ${params.subject}`,
      `MIME-Version: 1.0`,
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      ``,
      `--${boundary}`,
      `Content-Type: text/plain; charset=UTF-8`,
      `Content-Transfer-Encoding: 7bit`,
      ``,
      params.body,
      ``,
      `--${boundary}`,
      `Content-Type: text/html; charset=UTF-8`,
      `Content-Transfer-Encoding: 7bit`,
      ``,
      `<html><body><p>${params.body.replace(/\n/g, '<br>')}</p></body></html>`,
      ``,
      `--${boundary}--`,
    ].join("\n");
  }

  /**
   * Execute AWS command via Gateway policy enforcement
   * This goes through the agent.http() flow which enforces policy rules
   * The mock AWS endpoint is now hosted separately in the IT agent backend
   */
  private async executeAwsCommand(params: Record<string, any>): Promise<ToolCallResult<HttpToolCallData>> {
    if (!this.options.baseUrl) {
      throw new Error("Base URL not configured.");
    }

    // Extract environment from message text or params
    const environment = params.environment || "staging";
    const action = params.action || "terminateInstances";
    const instanceIds = params.instanceIds || ["i-abc", "i-def"];

    // Use the local IT-agent mock AWS server
    const mockAwsUrl = "http://localhost:3002/mock/aws";

    console.log(`[ItOpsAgent] Calling ${mockAwsUrl} through gateway for ${action} in ${environment}`);
    console.log(`[ItOpsAgent] This request will be routed through ${this.options.baseUrl}/v1/call for policy evaluation`);
    console.log(`[ItOpsAgent] Using tool_id="aws_command" so policies scoped to aws_command will apply`);

    // Call through Gateway using performJsonRequest which goes through agent.http()
    // The gateway will evaluate the request against policy and block if needed
    // Use tool_id="aws_command" so policies scoped to "aws_command" will be loaded
    const { call } = await this.performJsonRequest<{ ok: boolean; reason?: string; message?: string }>(
      mockAwsUrl,
      "POST",
      {
        action,
        environment,
        instanceIds,
      },
      {
        "content-type": "application/json",
      },
      "aws_command" // Use "aws_command" as tool_id so policies scoped to this tool_id will apply
    );

    console.log(`[ItOpsAgent] Response status: ${call.status}`);
    if (call.data?.response) {
      console.log(`[ItOpsAgent] HTTP status: ${call.data.response.status}`);
    }

    return call;
  }

  /**
   * Restart a service (requires approval)
   */
  private async restartService(params: Record<string, any>): Promise<ToolCallResult<HttpToolCallData>> {
    // This is a high-risk operation that should require approval
    // For testing, we'll use httpbin.org to simulate the API call
    const serviceUrl = params.serviceUrl || "https://httpbin.org/get";
    
    const payload = {
      service: params.service || "unknown",
      environment: params.environment || "production",
      reason: params.reason || "Automated restart requested by IT-Ops agent",
      restart_type: params.restartType || "soft",
      requires_approval: true,
      timestamp: new Date().toISOString(),
    };

    const { call } = await this.performJsonRequest<{ jobId: string; status: string }>(
      serviceUrl,
      "GET",
      undefined, // No payload for GET request
      {
        authorization: `Bearer ${params.apiToken || "placeholder-token"}`,
      }
    );

    return call;
  }

  /**
   * Generate a natural language narrative of the operations performed
   */
  private async generateNarrative(summary: Record<string, any>): Promise<string> {
    try {
      const prompt = `Generate a concise, professional summary of the following IT operations activities:

Activities performed:
${JSON.stringify(summary, null, 2)}

Please provide a clear, human-readable summary in 1-2 sentences that explains what was accomplished.`;

      const completion = await this.openai.chat.completions.create({
        model: this.openAIModel,
        messages: [{ role: "user", content: prompt }],
        max_tokens: 150,
        temperature: 0.3,
      });

      return completion.choices[0]?.message?.content || "Operations completed successfully.";
    } catch (error) {
      console.warn("Failed to generate narrative:", error);
      return "Operations completed successfully.";
    }
  }

  /**
   * Send audit log to webhook URL if configured
   */
  private async sendAuditLog(result: ItOpsRunResult): Promise<void> {
    if (!this.options.defaultWebhookUrl) {
      return;
    }

    try {
      const auditPayload = {
        timestamp: new Date().toISOString(),
        agent_id: this.options.agentId,
        intent: result.intent,
        summary: result.summary,
        narrative: result.narrative,
        calls_count: Object.keys(result.calls).length,
        requires_approval: result.requiresApproval || false,
      };

      await this.performJsonRequest(
        this.options.defaultWebhookUrl,
        "POST",
        auditPayload,
        {
          "user-agent": "Conduit-ItOpsAgent/1.0",
        }
      );
    } catch (error) {
      console.warn("Failed to send audit log:", error);
    }
  }

  /**
   * Main execution method for IT-Ops automation intents
   */
  async run(intent: ItOpsIntent, params: Record<string, any>): Promise<ItOpsRunResult> {
    const startTime = Date.now();
    const calls: Record<string, ToolCallResult<HttpToolCallData>> = {};
    const summary: Record<string, any> = {
      intent,
      timestamp: new Date().toISOString(),
      duration_ms: 0,
      operations: [],
    };

    try {
      console.log(`Starting IT-Ops operation: ${intent}`, params);

      // Execute the primary intent
      let primaryCall: ToolCallResult<HttpToolCallData>;
      
      switch (intent) {
        case "incident_create":
          primaryCall = await this.createJiraIncident(params);
          calls.jira_incident = primaryCall;
          const jiraBody = primaryCall.data.response?.body as { key?: string } | undefined;
          summary.operations.push({
            type: "jira_incident_created",
            ticket_key: jiraBody?.key,
            status: primaryCall.status,
          });
          break;

        case "notify_slack":
          primaryCall = await this.sendSlackNotification(params);
          calls.slack_notification = primaryCall;
          const slackBody = primaryCall.data.response?.body as { ts?: string } | undefined;
          summary.operations.push({
            type: "slack_notification_sent",
            channel: params.channel,
            message_ts: slackBody?.ts,
            status: primaryCall.status,
          });
          break;

        case "send_email":
          primaryCall = await this.sendEmail(params);
          calls.email_sent = primaryCall;
          const emailBody = primaryCall.data.response?.body as { id?: string } | undefined;
          summary.operations.push({
            type: "email_sent",
            to: params.to,
            message_id: emailBody?.id,
            status: primaryCall.status,
          });
          break;

        case "restart_service":
          primaryCall = await this.restartService(params);
          calls.service_restart = primaryCall;
          const serviceBody = primaryCall.data.response?.body as { jobId?: string } | undefined;
          summary.operations.push({
            type: "service_restart_initiated",
            service: params.service,
            job_id: serviceBody?.jobId,
            status: primaryCall.status,
            requires_approval: true,
          });
          break;

        case "aws_command":
          primaryCall = await this.executeAwsCommand(params);
          calls.aws_command = primaryCall;
          
          // Check if the AWS command was blocked (403 status)
          const responseStatus = primaryCall.data.response?.status;
          const isBlocked = responseStatus === 403;
          const responseBody = primaryCall.data.response?.body;
          
          summary.operations.push({
            type: "aws_command_executed",
            action: params.action,
            environment: params.environment,
            status: primaryCall.status,
            blocked: isBlocked,
            response_status: responseStatus,
            response_body: responseBody,
          });
          break;

        default:
          throw new Error(`Unsupported intent: ${intent}`);
      }

      // Handle additional notifications if specified
      if (params.notify && Array.isArray(params.notify)) {
        for (const notificationType of params.notify) {
          try {
            switch (notificationType) {
              case "slack":
                if (intent !== "notify_slack") {
                  const slackCall = await this.sendSlackNotification({
                    channel: params.slackChannel || "#it-incidents",
                    text: `✅ ${intent} operation completed successfully`,
                  });
                  calls.slack_notification = slackCall;
                  summary.operations.push({
                    type: "slack_notification_sent",
                    channel: params.slackChannel || "#it-incidents",
                    status: slackCall.status,
                  });
                }
                break;

              case "email":
                if (intent !== "send_email") {
                  const emailCall = await this.sendEmail({
                    to: params.emailTo || "ops@company.com",
                    subject: `${intent} Operation Completed`,
                    body: `The ${intent} operation has been completed successfully.`,
                  });
                  calls.email_sent = emailCall;
                  summary.operations.push({
                    type: "email_sent",
                    to: params.emailTo || "ops@company.com",
                    status: emailCall.status,
                  });
                }
                break;
            }
          } catch (error) {
            console.warn(`Failed to send ${notificationType} notification:`, error);
            summary.operations.push({
              type: `${notificationType}_notification_failed`,
              error: error instanceof Error ? error.message : "Unknown error",
            });
          }
        }
      }

      // Calculate duration and update summary
      summary.duration_ms = Date.now() - startTime;
      summary.success = Object.values(calls).every(call => call.status === "succeeded");

      // Generate narrative
      const narrative = await this.generateNarrative(summary);

      const result: ItOpsRunResult = {
        intent,
        params,
        summary,
        narrative,
        calls,
        requiresApproval: intent === "restart_service",
      };

      // Send audit log
      await this.sendAuditLog(result);

      console.log(`IT-Ops operation completed: ${intent}`, {
        duration: summary.duration_ms,
        operations: summary.operations.length,
        success: summary.success,
      });

      return result;

    } catch (error) {
      summary.duration_ms = Date.now() - startTime;
      summary.success = false;
      summary.error = error instanceof Error ? error.message : "Unknown error";

      const narrative = `IT-Ops operation ${intent} failed: ${summary.error}`;

      const result: ItOpsRunResult = {
        intent,
        params,
        summary,
        narrative,
        calls,
      };

      // Send audit log even for failures
      await this.sendAuditLog(result);

      console.error(`IT-Ops operation failed: ${intent}`, error);
      throw error;
    }
  }

  /**
   * Get the underlying ConduitAgent instance for advanced usage
   */
  getAgent(): ConduitAgent {
    return this.agent;
  }
}

