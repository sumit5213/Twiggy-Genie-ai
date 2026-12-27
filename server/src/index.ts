import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import { createDbClient } from './db/client.js';
import { seedDatabase } from './db/seed.js';
import { OrderSimulator } from './services/orderSimulator.js';
import { AuthedRequest, createApiRouter } from './api/routes.js';
import { createMcpRouter } from './mcp/mcpRouter.js';
import { streamGenieTurn } from './agent/genieAgent.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load root .env if present
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

async function main() {
  const port = Number(process.env.PORT ?? 3001);
  const webOrigin = process.env.WEB_ORIGIN ?? 'http://localhost:3000';
  const db = await createDbClient();
  const seeded = await seedDatabase(db);
  console.log(
    `[Twiggy DB] Ready (${db.dialect}). Restaurants seeded: ${seeded.restaurantsSeeded}, dishes seeded: ${seeded.dishesSeeded}`
  );

  const simulator = new OrderSimulator();
  const app = express();

  app.use(
    cors({
      origin: [webOrigin, 'http://127.0.0.1:3000', 'http://localhost:3001'],
      credentials: true,
      exposedHeaders: ['mcp-session-id'],
    })
  );
  app.use(express.json({ limit: '2mb' }));

  const getMcpBaseUrl = () => `http://127.0.0.1:${port}`;

  app.use(
    '/api',
    createApiRouter(db, simulator, {
      getMcpBaseUrl: () => process.env.PUBLIC_URL || `http://localhost:${port}`,
      onChatRoute: async (req: AuthedRequest, res) => {
        const user = req.user!;
        const token = req.authToken!;
        const { messages, session_id, llm } = req.body ?? {};

        if (!Array.isArray(messages) || messages.length === 0) {
          res.status(400).json({ error: 'messages array is required' });
          return;
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });

        const emit = (event: string, data: unknown) => {
          if (!res.writableEnded) {
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
          }
        };

        try {
          await streamGenieTurn(
            {
              db,
              user,
              bearerToken: token,
              mcpUrl: `${getMcpBaseUrl()}/mcp`,
              sessionId: typeof session_id === 'string' ? session_id : 'default',
              messages: messages.map((m: { role: string; content: string }) => ({
                role: m.role === 'assistant' ? 'assistant' : 'user',
                content: String(m.content ?? ''),
              })),
              llmOverride: llm,
            },
            emit
          );
        } catch (err) {
          emit('error', {
            code: 'CHAT_ERROR',
            message: err instanceof Error ? err.message : 'Agent error',
          });
        } finally {
          if (!res.writableEnded) {
            res.end();
          }
        }
      },
    })
  );

  app.use('/mcp', createMcpRouter(db, simulator));

  app.get('/', (_req, res) => {
    res.json({
      name: 'Twiggy Commerce & MCP Server',
      mcp_endpoint: '/mcp',
      eval_token_endpoint: '/api/eval/token',
      health: '/api/health',
    });
  });

  const server = app.listen(port, () => {
    console.log(`[Twiggy Server] Listening on http://localhost:${port}`);
    console.log(`[Twiggy MCP] Streamable HTTP endpoint at http://localhost:${port}/mcp`);
  });

  const shutdown = async () => {
    simulator.stopAll();
    server.close();
    await db.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
