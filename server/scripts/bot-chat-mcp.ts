/**
 * An MCP server, over stdio, for talking to a person's Bots from another agent.
 *
 * It is a thin front on the conversation routes (`/api/delivery/conversations`), called with an API
 * token the person made for the Bots they want reached (delivery/api-tokens.ts). Run it where the
 * calling agent runs, not on the Principal AI server:
 *
 *     OPENBOT_URL=https://openbot.example OPENBOT_TOKEN=obt_... bun server/scripts/bot-chat-mcp.ts
 *
 * The token is read from the environment and is never returned by a tool, so it stays out of the
 * calling agent's conversation.
 */
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createBotChat } from "../src/mcp/bot-chat";
import { botChatTools } from "../src/mcp/tools";

// The client lives in src/mcp so the hosted server can use it too. Re-exported for the tests and for
// anything that already imports it from here.
export { createBotChat, replyTo, textOf } from "../src/mcp/bot-chat";

function serve(chat: ReturnType<typeof createBotChat>) {
  const server = new McpServer({ name: "openbot-bot-chat", version: "1.0.0" });
  const answer = async (work: Promise<unknown>) => {
    try {
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(await work, null, 2) },
        ],
      };
    } catch (error) {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: error instanceof Error ? error.message : String(error),
          },
        ],
      };
    }
  };
  for (const tool of botChatTools()) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.input,
        annotations: {
          ...(tool.readOnly ? { readOnlyHint: true } : {}),
          ...(tool.destructive ? { destructiveHint: true } : {}),
        },
      },
      (args: unknown) => answer(tool.run(chat, args as never)),
    );
  }
  return server;
}

if (import.meta.main) {
  const url = process.env.OPENBOT_URL?.trim();
  const token = process.env.OPENBOT_TOKEN?.trim();
  if (!url || !token) {
    console.error(
      "Set OPENBOT_URL to the Principal AI address and OPENBOT_TOKEN to an API token.",
    );
    process.exit(1);
  }
  await serve(createBotChat({ url, token })).connect(
    new StdioServerTransport(),
  );
}
