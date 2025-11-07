import 'dotenv/config';

// Simple API key tester
async function testApiKeys() {
  console.log("🧪 Testing API Keys...\n");

  // Test 1: Slack
  if (process.env.SLACK_BOT_TOKEN && process.env.SLACK_BOT_TOKEN !== 'xoxb-dummy-slack-token') {
    console.log("📡 Testing Slack API...");
    try {
      const response = await fetch('https://slack.com/api/auth.test', {
        headers: {
          'Authorization': `Bearer ${process.env.SLACK_BOT_TOKEN}`,
          'Content-Type': 'application/json'
        }
      });
      const data = await response.json();
      if (data.ok) {
        console.log("✅ Slack: Connected as", data.user);
      } else {
        console.log("❌ Slack Error:", data.error);
      }
    } catch (error) {
      console.log("❌ Slack Error:", error.message);
    }
  } else {
    console.log("⏭️ Slack: No token provided");
  }

  // Test 2: Jira
  if (process.env.JIRA_API_URL && process.env.JIRA_API_URL !== 'https://dummy.atlassian.net') {
    console.log("\n📡 Testing Jira API...");
    try {
      const auth = Buffer.from(`${process.env.JIRA_EMAIL}:${process.env.JIRA_API_TOKEN}`).toString('base64');
      const response = await fetch(`${process.env.JIRA_API_URL}/rest/api/3/myself`, {
        headers: {
          'Authorization': `Basic ${auth}`,
          'Content-Type': 'application/json'
        }
      });
      const data = await response.json();
      if (data.accountId) {
        console.log("✅ Jira: Connected as", data.displayName);
      } else {
        console.log("❌ Jira Error:", data.errorMessages?.[0] || "Unknown error");
      }
    } catch (error) {
      console.log("❌ Jira Error:", error.message);
    }
  } else {
    console.log("\n⏭️ Jira: No credentials provided");
  }

  // Test 3: Gmail API Key
  if (process.env.GMAIL_API_KEY && process.env.GMAIL_API_KEY !== 'dummy-gmail-key') {
    console.log("\n📡 Testing Gmail API Key...");
    try {
      const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/profile?key=${process.env.GMAIL_API_KEY}`);
      const data = await response.json();
      if (data.emailAddress) {
        console.log("✅ Gmail: API Key valid");
      } else {
        console.log("❌ Gmail Error:", data.error?.message || "Invalid API key");
      }
    } catch (error) {
      console.log("❌ Gmail Error:", error.message);
    }
  } else {
    console.log("\n⏭️ Gmail: No API key provided");
  }

  // Test 4: Webhook URL
  if (process.env.WEBHOOK_URL && process.env.WEBHOOK_URL !== 'https://dummy-webhook.com/audit') {
    console.log("\n📡 Testing Webhook URL...");
    try {
      const response = await fetch(process.env.WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ test: 'IT-Ops Agent Test', timestamp: new Date().toISOString() })
      });
      if (response.ok) {
        console.log("✅ Webhook: Test message sent successfully");
      } else {
        console.log("❌ Webhook Error:", response.status, response.statusText);
      }
    } catch (error) {
      console.log("❌ Webhook Error:", error.message);
    }
  } else {
    console.log("\n⏭️ Webhook: No URL provided");
  }

  console.log("\n🎯 Summary:");
  console.log("===========");
  console.log("Add your real API keys to .env file to test integrations");
  console.log("For webhook testing, use: https://webhook.site/");
}

testApiKeys().catch(console.error);
