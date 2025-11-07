import express from 'express';

const app = express();
app.use(express.json());

const PORT = 3002;

/**
 * Mock AWS EC2 API endpoint
 * Simulates AWS EC2 instance operations
 */
app.post("/mock/aws", async (req, res) => {
  const { action, environment, instanceIds } = req.body;
  
  console.log(`[Mock AWS] Received ${action} request for ${environment} environment`);
  console.log(`[Mock AWS] Instance IDs: ${instanceIds?.join(', ') || 'none'}`);
  
  // Simulate AWS API response
  const mockResponse = {
    ok: true,
    result: {
      action,
      environment,
      instanceIds,
      status: "completed",
      message: `Successfully executed ${action} on ${instanceIds?.length || 0} instance(s) in ${environment}`,
      awsRequestId: `mock-aws-${Date.now()}`,
      timestamp: new Date().toISOString()
    }
  };
  
  console.log(`[Mock AWS] Returning success response`);
  res.status(200).json(mockResponse);
});

// Health check endpoint
app.get("/health", (req, res) => {
  res.json({ 
    status: "healthy", 
    service: "mock-aws-server",
    timestamp: new Date().toISOString() 
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 Mock AWS Server running on http://localhost:${PORT}`);
  console.log(`📡 Endpoints:`);
  console.log(`   - Health: http://localhost:${PORT}/health`);
  console.log(`   - Mock AWS: http://localhost:${PORT}/mock/aws`);
  console.log(`\n🔄 Server is running. Press Ctrl+C to stop.\n`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('📴 SIGTERM received, shutting down gracefully');
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('📴 SIGINT received, shutting down gracefully');
  process.exit(0);
});

