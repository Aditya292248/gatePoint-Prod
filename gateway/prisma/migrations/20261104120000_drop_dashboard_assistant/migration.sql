-- Removes the dashboard AI assistant. This permanently deletes all stored assistant conversations and messages.

-- DropForeignKey
ALTER TABLE "DashboardAssistantMessage" DROP CONSTRAINT "DashboardAssistantMessage_conversationId_fkey";

-- DropTable
DROP TABLE "DashboardAssistantConversation";

-- DropTable
DROP TABLE "DashboardAssistantMessage";
