import crypto from 'node:crypto';
import { Request, Response, Router } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { DbClient } from '../db/client.js';
import { getUserByToken } from '../services/authService.js';
import { OrderSimulator } from '../services/orderSimulator.js';
import { UserProfile } from '../types.js';
import { createTwiggyMcpServer } from './createMcpServer.js';

interface McpSessionEntry {
  userId: string;
  transport: StreamableHTTPServerTransport;
  mcpServer: McpServer;
  lastUsedAt: number;
}

function extractBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim();
}

export function createMcpRouter(db: DbClient, simulator: OrderSimulator): Router {
  const router = Router();
  const sessions = new Map<string, McpSessionEntry>();

  const cleanupInterval = setInterval(() => {
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [sid, entry] of sessions.entries()) {
      if (entry.lastUsedAt < cutoff) {
        sessions.delete(sid);
        entry.transport.close().catch(() => {});
        entry.mcpServer.close().catch(() => {});
      }
    }
  }, 5 * 60 * 1000);
  if (typeof cleanupInterval.unref === 'function') {
    cleanupInterval.unref();
  }

  async function authenticate(req: Request, res: Response): Promise<UserProfile | null> {
    const token = extractBearerToken(req);
    const user = await getUserByToken(db, token);
    if (!user) {
      res
        .status(401)
        .setHeader('WWW-Authenticate', 'Bearer realm="twiggy-mcp"')
        .json({
          jsonrpc: '2.0',
          error: {
            code: -32001,
            message: 'Unauthorized: valid Authorization: Bearer <token> header required.',
          },
          id: null,
        });
      return null;
    }
    return user;
  }

  router.post('/', async (req: Request, res: Response) => {
    const user = await authenticate(req, res);
    if (!user) return;

    try {
      const sessionId = req.headers['mcp-session-id'] as string | undefined;

      if (sessionId) {
        const entry = sessions.get(sessionId);
        if (!entry) {
          res.status(404).json({
            jsonrpc: '2.0',
            error: { code: -32001, message: 'MCP session not found or expired' },
            id: null,
          });
          return;
        }
        if (entry.userId !== user.id) {
          res.status(403).json({
            jsonrpc: '2.0',
            error: { code: -32003, message: 'Forbidden: session belongs to a different user' },
            id: null,
          });
          return;
        }
        entry.lastUsedAt = Date.now();
        await entry.transport.handleRequest(req, res, req.body);
        return;
      }

      if (isInitializeRequest(req.body)) {
        const mcpServer = createTwiggyMcpServer(db, simulator, user);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
          onsessioninitialized: (sid) => {
            sessions.set(sid, {
              userId: user.id,
              transport,
              mcpServer,
              lastUsedAt: Date.now(),
            });
          },
        });
        transport.onclose = () => {
          if (transport.sessionId) {
            sessions.delete(transport.sessionId);
          }
          mcpServer.close().catch(() => {});
        };
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }

      res.status(400).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Bad Request: mcp-session-id header missing and request is not initialize.',
        },
        id: null,
      });
    } catch (err) {
      console.error('MCP POST error:', err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal MCP server error' },
          id: null,
        });
      }
    }
  });

  router.get('/', async (req: Request, res: Response) => {
    const user = await authenticate(req, res);
    if (!user) return;
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    if (!sessionId || !sessions.has(sessionId)) {
      res.status(400).send('Invalid or missing mcp-session-id');
      return;
    }
    const entry = sessions.get(sessionId)!;
    if (entry.userId !== user.id) {
      res.status(403).send('Forbidden');
      return;
    }
    entry.lastUsedAt = Date.now();
    await entry.transport.handleRequest(req, res);
  });

  router.delete('/', async (req: Request, res: Response) => {
    const user = await authenticate(req, res);
    if (!user) return;
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    if (!sessionId || !sessions.has(sessionId)) {
      res.status(404).send('Session not found');
      return;
    }
    const entry = sessions.get(sessionId)!;
    if (entry.userId !== user.id) {
      res.status(403).send('Forbidden');
      return;
    }
    await entry.transport.handleRequest(req, res);
    sessions.delete(sessionId);
  });

  return router;
}
