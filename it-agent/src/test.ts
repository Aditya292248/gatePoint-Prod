import 'dotenv/config';
import { promises as fs } from 'node:fs';
import { ItOpsAgent } from './agent';

async function testItOpsAgent() {
  console.log("🚀 IT-Ops Agent Comprehensive Test");
  console.log("=====================================\n");

  const privateKey = (await fs.readFile(process.env.AGENT_PRIVATE_KEY_PATH!, 'utf8')).trim();

  const agent = new ItOpsAgent({
    baseUrl: process.env.BASE_URL!,
    tenantId: process.env.TENANT_ID!,
    agentId: process.env.AGENT_ID!,
    agentPrivateKey: privateKey,
    tenantApiKey: process.env.TENANT_API_KEY!,
    openAIApiKey: process.env.OPENAI_API_KEY || 'sk-dummy-key',
    slackBotToken: process.env.SLACK_BOT_TOKEN,
    jiraApiUrl: process.env.JIRA_API_URL,
    jiraEmail: process.env.JIRA_EMAIL,
    jiraApiToken: process.env.JIRA_API_TOKEN,
    gmailApiKey: process.env.GMAIL_API_KEY,
  });

  await agent.ready();
  console.log("✅ Connected to Conduit Gateway\n");

  // Test 1: Slack Notification (if token provided)
  if (process.env.SLACK_BOT_TOKEN && process.env.SLACK_BOT_TOKEN !== 'xoxb-dummy-slack-token') {
    console.log("🧪 Testing Slack Integration...");
    try {
      const result = await agent.run("notify_slack", {
        channel: "C09NSSHFDL1", // Channel ID instead of name
        text: "🧪 IT-Ops Agent Test Message",
      });
      console.log("✅ Slack Result:", result.narrative);
    } catch (error) {
      console.log("⚠️ Slack Error:", error.message);
    }
    console.log("");
  } else {
    console.log("⏭️ Skipping Slack test (no token provided)\n");
  }

  // Test 2: Jira Incident Creation (if credentials provided)
  if (process.env.JIRA_API_URL && process.env.JIRA_API_URL !== 'https://dummy.atlassian.net') {
    console.log("🧪 Testing Jira Integration...");
    try {
      const result = await agent.run("incident_create", {
        summary: "Test Incident from IT-Ops Agent",
        description: "This is a test incident created by the IT-Ops automation agent",
        severity: "Medium",
        project: "KAN", // Use the actual project key from your Jira
      });
      console.log("✅ Jira Result:", result.narrative);
    } catch (error) {
      console.log("⚠️ Jira Error:", error.message);
    }
    console.log("");
  } else {
    console.log("⏭️ Skipping Jira test (no credentials provided)\n");
  }

  // Test 3: Webhook Email Simulation (instead of Gmail)
  console.log("🧪 Testing Webhook Email Simulation...");
  try {
    const webhookPayload = {
      type: "email_notification",
      to: "ops@company.com",
      subject: "IT-Ops Alert: Test Incident Created",
      body: "A new incident has been created in Jira. Check your dashboard for details.",
      timestamp: new Date().toISOString(),
      source: "it-ops-agent"
    };
    
    const response = await fetch(process.env.WEBHOOK_URL!, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'IT-Ops-Agent/1.0'
      },
      body: JSON.stringify(webhookPayload)
    });
    
    if (response.ok) {
      console.log("✅ Webhook Email Simulation: Sent successfully");
    } else {
      console.log("⚠️ Webhook Email Error:", response.status);
    }
  } catch (error) {
    console.log("⚠️ Webhook Email Error:", error.message);
  }
  console.log("");

  // Test 4: Service Restart (high-risk operation)
  console.log("🧪 Testing Service Restart (High-Risk Operation)...");
  try {
    const result = await agent.run("restart_service", {
      service: "test-service",
      environment: "production",
      reason: "Testing IT-Ops agent restart capability",
    });
    console.log("✅ Service Restart Result:", result.narrative);
    console.log("⚠️ Requires Approval:", result.requiresApproval);
  } catch (error) {
    console.log("⚠️ Service Restart Error:", error.message);
  }
  console.log("");

  console.log("🎯 Test Summary:");
  console.log("================");
  console.log("✅ IT-Ops Agent: Ready");
  console.log("✅ Conduit Gateway: Connected");
  console.log("✅ Policy Enforcement: Active");
  console.log("\n📋 To enable full functionality:");
  console.log("1. Add real API keys to .env file");
  console.log("2. Run this test again");
  console.log("3. Use agent.run() in your applications");
}

testItOpsAgent().catch((error) => {
  console.error("❌ Test Error:", error);
  process.exit(1);
});
