import 'dotenv/config';

async function testWebhooks() {
  const baseUrl = 'http://localhost:3001';
  
  console.log('🧪 Testing IT-Ops Automation Server Webhooks\n');
  
  // Test 1: Health Check
  console.log('1️⃣ Testing Health Check...');
  try {
    const healthResponse = await fetch(`${baseUrl}/health`);
    const healthData = await healthResponse.json();
    console.log('✅ Health Check:', healthData);
  } catch (error) {
    console.log('❌ Health Check Failed:', error.message);
  }
  
  console.log('\n2️⃣ Testing Jira Webhook (Issue Created)...');
  try {
    const jiraPayload = {
      eventType: 'jira:issue_created',
      issue: {
        key: 'KAN-123',
        fields: {
          summary: 'Test Incident from Webhook',
          description: 'This is a test incident created via webhook automation'
        }
      }
    };
    
    const jiraResponse = await fetch(`${baseUrl}/webhooks/jira`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(jiraPayload)
    });
    
    const jiraData = await jiraResponse.json();
    console.log('✅ Jira Webhook Response:', jiraData);
  } catch (error) {
    console.log('❌ Jira Webhook Failed:', error.message);
  }
  
  console.log('\n3️⃣ Testing Slack Webhook (Message)...');
  try {
    const slackPayload = {
      type: 'message',
      text: 'This is an urgent incident that needs attention!',
      channel: 'C09NSSHFDL1',
      user: 'U1234567890'
    };
    
    const slackResponse = await fetch(`${baseUrl}/webhooks/slack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(slackPayload)
    });
    
    const slackData = await slackResponse.json();
    console.log('✅ Slack Webhook Response:', slackData);
  } catch (error) {
    console.log('❌ Slack Webhook Failed:', error.message);
  }
  
  console.log('\n4️⃣ Testing Slack Webhook (Bot Mention)...');
  try {
    const mentionPayload = {
      type: 'app_mention',
      text: '<@U1234567890> help me create a ticket',
      channel: 'C09NSSHFDL1',
      user: 'U1234567890'
    };
    
    const mentionResponse = await fetch(`${baseUrl}/webhooks/slack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mentionPayload)
    });
    
    const mentionData = await mentionResponse.json();
    console.log('✅ Slack Mention Response:', mentionData);
  } catch (error) {
    console.log('❌ Slack Mention Failed:', error.message);
  }
  
  console.log('\n🎯 Webhook Testing Complete!');
  console.log('\n📋 What to expect:');
  console.log('• Health check should return server status');
  console.log('• Jira webhook should trigger Slack notifications');
  console.log('• Slack message with "incident" should create Jira ticket');
  console.log('• Slack mention should get bot response');
  console.log('\n💡 Check your Slack channel and Jira for the automated actions!');
}

testWebhooks().catch(console.error);
