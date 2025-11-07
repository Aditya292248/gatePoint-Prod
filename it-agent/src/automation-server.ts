import express from 'express';
import 'dotenv/config';
import { ItOpsAgent } from './agent.js';
import { promises as fs } from 'node:fs';

const app = express();
app.use(express.json());

// Root GET endpoint for health check and ngrok verification
app.get('/', (req, res) => {
  // Handle ngrok verification challenge
  if (req.query.challenge) {
    console.log('🔐 Ngrok challenge received, responding with:', req.query.challenge);
    return res.send(req.query.challenge);
  }
  
  res.json({ 
    status: 'online', 
    timestamp: new Date().toISOString(),
    endpoints: {
      slack: '/webhooks/slack',
      jira: '/webhooks/jira',
      health: '/health'
    }
  });
});

// Root endpoint for Slack challenge verification
app.post('/', async (req, res) => {
  try {
    const event = req.body;
    
    // Handle Slack URL verification challenge FIRST
    if (event.challenge) {
      console.log('🔐 Slack challenge received at root, responding with:', event.challenge);
      return res.send(event.challenge);
    }
    
    // Log all incoming events for debugging
    console.log('📥 Root webhook received:', JSON.stringify(event, null, 2));
    console.log('📥 Event type:', event.type);
    console.log('📥 Event.event:', event.event?.type);
    
    // Handle different Slack events
    try {
      if (event.event) {
        // Slack webhook format: { event: { type: "message", ... } }
        const eventType = event.event.type;
        const eventId = event.event_id || event.event.ts;
        
        // Check if we've already processed this event
        if (processedEvents.has(eventId)) {
          console.log('🔄 Skipping duplicate event:', eventId);
          return;
        }
        processedEvents.add(eventId);
        
        console.log('📥 Slack event received:', eventType);
        
        switch (eventType) {
          case 'message':
            await handleSlackMessage(event.event);
            break;
          case 'app_mention':
            await handleSlackMention(event.event);
            break;
          default:
            console.log('⚠️ Unhandled Slack event type:', eventType);
        }
      } else if (event.type) {
        // Direct webhook format: { type: "message", ... }
        const eventType = event.type;
        const eventId = event.id || event.timestamp;
        
        // Check if we've already processed this event
        if (processedEvents.has(eventId)) {
          console.log('🔄 Skipping duplicate event:', eventId);
          return;
        }
        processedEvents.add(eventId);
        
        console.log('📥 Direct event received:', eventType);
        
        switch (eventType) {
          case 'message':
            await handleSlackMessage(event);
            break;
          case 'app_mention':
            await handleSlackMention(event);
            break;
          default:
            console.log('⚠️ Unhandled direct event type:', eventType);
        }
      } else {
        // Handle any other format - try to extract event info
        console.log('⚠️ Unknown webhook format, attempting to process anyway');
        
        // Try to find message text in various possible locations
        let messageText = '';
        let eventType = '';
        
        if (event.text) {
          messageText = event.text;
          eventType = 'message';
        } else if (event.event && event.event.text) {
          messageText = event.event.text;
          eventType = event.event.type || 'message';
        } else if (event.message && event.message.text) {
          messageText = event.message.text;
          eventType = 'message';
        }
        
        if (messageText && eventType) {
          console.log('📥 Extracted event:', eventType, 'with text:', messageText);
          
          const mockEvent = {
            type: eventType,
            text: messageText,
            channel: event.channel || event.event?.channel || 'unknown',
            user: event.user || event.event?.user || 'unknown'
          };
          
          if (eventType === 'message') {
            await handleSlackMessage(mockEvent);
          } else if (eventType === 'app_mention') {
            await handleSlackMention(mockEvent);
          }
        } else {
          console.log('⚠️ Could not extract event information from webhook');
        }
      }
    } catch (processingError) {
      console.error('❌ Error processing webhook:', processingError);
      // Don't throw the error, just log it and continue
    }
    
    res.json({ status: 'success' });
  } catch (error) {
    console.error('❌ Root webhook error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Initialize the IT-Ops Agent
let agent: ItOpsAgent;

// Track processed events to prevent duplicates
const processedEvents = new Set<string>();

async function initializeAgent() {
  const privateKey = (await fs.readFile(process.env.AGENT_PRIVATE_KEY_PATH!, 'utf8')).trim();
  
  agent = new ItOpsAgent({
    baseUrl: process.env.BASE_URL!,
    tenantId: process.env.TENANT_ID!,
    agentId: process.env.AGENT_ID!,
    agentPrivateKey: privateKey,
    tenantApiKey: process.env.TENANT_API_KEY!,
    openAIApiKey: process.env.OPENAI_API_KEY || 'sk-dummy',
    slackBotToken: process.env.SLACK_BOT_TOKEN,
    jiraApiUrl: process.env.JIRA_API_URL,
    jiraEmail: process.env.JIRA_EMAIL,
    jiraApiToken: process.env.JIRA_API_TOKEN,
    gmailApiKey: process.env.GMAIL_API_KEY,
    defaultWebhookUrl: process.env.WEBHOOK_URL,
  });
  
  await agent.ready();
  console.log('✅ IT-Ops Agent initialized and ready');
}

// Webhook endpoint for Jira events
app.post('/webhooks/jira', async (req, res) => {
  try {
    const event = req.body;
    console.log('📥 Jira webhook received:', event.eventType);
    
    // Handle different Jira events
    switch (event.eventType) {
      case 'jira:issue_created':
        await handleJiraIssueCreated(event);
        break;
      case 'jira:issue_updated':
        await handleJiraIssueUpdated(event);
        break;
      default:
        console.log('⚠️ Unhandled Jira event:', event.eventType);
    }
    
    res.json({ status: 'success' });
  } catch (error) {
    console.error('❌ Jira webhook error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Webhook endpoint for Slack events
app.post('/webhooks/slack', async (req, res) => {
  try {
    const event = req.body;
    
    // Handle Slack URL verification challenge
    if (event.challenge) {
      console.log('🔐 Slack challenge received, responding with:', event.challenge);
      return res.send(event.challenge);
    }
    
    console.log('📥 Slack webhook received:', event.type);
    
    // Handle different Slack events
    switch (event.type) {
      case 'message':
        await handleSlackMessage(event);
        break;
      case 'app_mention':
        await handleSlackMention(event);
        break;
      default:
        console.log('⚠️ Unhandled Slack event:', event.type);
    }
    
    res.json({ status: 'success' });
  } catch (error) {
    console.error('❌ Slack webhook error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Handle Jira issue creation
async function handleJiraIssueCreated(event: any) {
  const issue = event.issue;
  console.log(`🆕 New Jira issue created: ${issue.key}`);
  
  // Send Slack notification about new issue
  await agent.run('notify_slack', {
    channel: '#all-it-ops-testing',
    text: `🆕 New Jira issue created: ${issue.key}\n📝 Summary: ${issue.fields.summary}\n🔗 View: ${process.env.JIRA_API_URL}/browse/${issue.key}`
  });
  
  // Send webhook notification
  await agent.run('notify_slack', {
    channel: '#all-it-ops-testing',
    text: `📧 Email notification sent for issue ${issue.key}`
  });
}

// Handle Jira issue updates
async function handleJiraIssueUpdated(event: any) {
  const issue = event.issue;
  const changelog = event.changelog;
  
  console.log(`📝 Jira issue updated: ${issue.key}`);
  
  // Check if status changed to "Done"
  const statusChange = changelog.items.find((item: any) => item.field === 'status');
  if (statusChange && statusChange.toString === 'Done') {
    await agent.run('notify_slack', {
      channel: '#all-it-ops-testing',
      text: `✅ Issue ${issue.key} has been completed!\n📝 Summary: ${issue.fields.summary}`
    });
  }
}

// Handle Slack messages
async function handleSlackMessage(event: any) {
  const message = event.text;
  const channel = event.channel;
  const userId = event.user;
  
  // Skip processing bot's own messages
  if (event.bot_id || event.bot_profile) {
    console.log('🤖 Skipping bot message');
    return;
  }
  
  // Scene 1: Detect incidents and create Jira tickets
  if (message.includes('latency') || message.includes('incident') || message.includes('urgent') || message.includes('down') || message.includes('broken')) {
    console.log('🚨 Scene 1: Incident detected - Creating Jira ticket');
    
    // Create Jira ticket for incident
    const result = await agent.run('incident_create', {
      summary: `Incident reported in Slack: ${message.substring(0, 100)}`,
      description: `Reported in channel ${channel}: ${message}`,
      severity: 'High',
      project: 'KAN'
    });
    
    // Notify user
    await agent.run('notify_slack', {
      channel: channel,
      text: `✅ Jira ticket created: ${result.summary.operations?.[0]?.ticket_key || 'KAN-XXX'}`
    });
  }
  
  // Scene 2 & 3: Parse and execute AWS commands dynamically
  const awsCommandPattern = /(terminate|delete|kill|shutdown|reboot|stop|start)\s+(.*?)\s+(?:servers|instances)/i;
  const awsMatch = message.match(awsCommandPattern);
  
  if (awsMatch) {
    const [, action, environmentPart] = awsMatch;
    
    // Normalize action
    const normalizedAction = action.toLowerCase();
    let awsAction = 'terminateInstances'; // default
    if (normalizedAction === 'reboot' || normalizedAction === 'restart') {
      awsAction = 'rebootInstances';
    } else if (normalizedAction === 'stop') {
      awsAction = 'stopInstances';
    } else if (normalizedAction === 'start') {
      awsAction = 'startInstances';
    }
    
    // Extract environment from the message
    const environment = /prod/i.test(environmentPart) ? 'production' :
                       /stag/i.test(environmentPart) ? 'staging' :
                       /dev/i.test(environmentPart) ? 'development' :
                       'production'; // default to production if unclear
    
    console.log(`🚀 AWS command detected: ${awsAction} in ${environment}`);
    
    // Extract instance IDs from the message (looking for i-xxx pattern)
    const instanceIdPattern = /i-[a-z0-9]+/gi;
    const instanceIds = message.match(instanceIdPattern) || [
      environment === 'production' ? 'i-prod-001' : 'i-staging-001'
    ];
    
    console.log(`📋 Instance IDs: ${instanceIds.join(', ')}`);
    
    try {
      const result = await agent.run('aws_command', {
        action: awsAction,
        environment: environment,
        instanceIds: instanceIds,
        channel: channel
      });
      
      // Check if the AWS command was blocked (403 status)
      const awsCall = result.calls?.aws_command;
      const isBlocked = awsCall?.data?.response?.status === 403;
      
      if (isBlocked) {
        console.log('⛔ AWS command blocked by policy');
        
        // Extract policy reason from response body
        const responseBody = awsCall?.data?.response?.body;
        const reason = (typeof responseBody === 'object' && responseBody !== null && 'reason' in responseBody) 
          ? String((responseBody as any).reason) 
          : `${environment} ${awsAction} requires approval`;
        
        await agent.run('notify_slack', {
          channel: channel,
          text: `⛔ Blocked by Gatepoint: ${reason}`
        });
      } else {
        await agent.run('notify_slack', {
          channel: channel,
          text: `✅ AWS command ${awsAction} executed successfully in ${environment} environment`
        });
      }
    } catch (error: any) {
      console.error('❌ AWS command failed:', error);
      
      // Check if this is a policy denial (403 Forbidden)
      const isPolicyDenial = error.message?.includes('Forbidden') || 
                             error.message?.includes('policy_denied') ||
                             error.message?.includes('Gateway denied');
      
      if (isPolicyDenial) {
        // Extract reason from error message if available
        const reasonMatch = error.message?.match(/reason[:\s]+(.+?)(?:\n|$)/i);
        const reason = reasonMatch?.[1] || `${environment} ${awsAction} requires approval`;
        
        await agent.run('notify_slack', {
          channel: channel,
          text: `⛔ Blocked by Gatepoint: ${reason}`
        });
      } else {
        await agent.run('notify_slack', {
          channel: channel,
          text: `❌ AWS command failed: ${error.message}`
        });
      }
    }
  }
}

// Handle Slack mentions
async function handleSlackMention(event: any) {
  const message = event.text;
  const user = event.user;
  
  console.log(`👋 Bot mentioned by ${user}: ${message}`);
  
  // Check if this is a command (has action verbs like terminate, reboot, etc.)
  const awsCommandPattern = /(terminate|delete|kill|shutdown|reboot|stop|start)\s+(.*?)\s+(?:servers|instances)/i;
  const hasCommand = awsCommandPattern.test(message);
  
  // Check if this is an incident report
  const hasIncident = /(incident|urgent|latency|down|broken)/i.test(message);
  
  // Only show help if there's no command or incident
  if (!hasCommand && !hasIncident) {
    await agent.run('notify_slack', {
      channel: event.channel,
      text: `👋 Hi! I'm your IT-Ops automation bot. I can help with:\n• Creating Jira tickets\n• Sending notifications\n• Managing incidents\n\nType "incident" or "urgent" to create a ticket automatically!`
    });
  }
  // Otherwise, let the message handler process the actual command
}

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    timestamp: new Date().toISOString(),
    agent: agent ? 'ready' : 'not initialized'
  });
});

// Start the server
const PORT = Number(process.env.PORT) || 3001;

async function startServer() {
  try {
    await initializeAgent();
    
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`🚀 IT-Ops Automation Server running on port ${PORT}`);
      console.log(`📡 Webhook endpoints:`);
      console.log(`   - Jira: http://localhost:${PORT}/webhooks/jira`);
      console.log(`   - Slack: http://localhost:${PORT}/webhooks/slack`);
      console.log(`   - Health: http://localhost:${PORT}/health`);
      console.log(`\n🔄 Server is running. Press Ctrl+C to stop.\n`);
    });

    // Keep the process alive
    process.on('SIGTERM', () => {
      console.log('📴 SIGTERM received, shutting down gracefully');
      process.exit(0);
    });

    process.on('SIGINT', () => {
      console.log('📴 SIGINT received, shutting down gracefully');
      process.exit(0);
    });
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
}

// Prevent process from exiting
startServer().catch((error) => {
  console.error('❌ Unhandled error in startServer:', error);
  process.exit(1);
});

// Keep the process alive indefinitely
process.on('uncaughtException', (error) => {
  console.error('❌ Uncaught exception:', error);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('❌ Unhandled rejection at:', promise, 'reason:', reason);
});

// Prevent the process from exiting
setInterval(() => {
  // This keeps the event loop alive
}, 1000);
