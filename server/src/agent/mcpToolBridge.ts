import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { jsonSchema, tool, CoreTool } from 'ai';
import { isExplicitOrderConfirmation, isInjectedAddressOverride } from '../utils/guardrails.js';
import { UserProfile } from '../types.js';

export interface ToolTraceEntry {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  result: unknown;
  isError: boolean;
  durationMs: number;
}

export interface AgentTurnContext {
  user: UserProfile;
  latestUserMessage: string;
  hadPendingPreviewBeforeTurn: boolean;
  hadPendingHighValuePreviewBeforeTurn: boolean;
  onToolEvent?: (event: {
    phase: 'start' | 'finish';
    toolCallId: string;
    toolName: string;
    args: Record<string, unknown>;
    result?: unknown;
    isError?: boolean;
    durationMs?: number;
  }) => void;
}

export async function connectMcpClient(
  mcpUrl: string,
  bearerToken: string
): Promise<{
  client: Client;
  close: () => Promise<void>;
}> {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
      },
    },
  });

  const client = new Client(
    { name: 'twiggy-genie-agent', version: '1.0.0' },
    { capabilities: {} }
  );

  await client.connect(transport);

  return {
    client,
    close: async () => {
      try {
        await client.close();
      } catch {
        // ignore close errors
      }
    },
  };
}

function parseMcpToolResult(raw: Awaited<ReturnType<Client['callTool']>>): unknown {
  if ('structuredContent' in raw && raw.structuredContent !== undefined) {
    return raw.structuredContent;
  }
  const content = (raw as { content?: Array<{ type: string; text?: string }> }).content;
  const textPart = content?.find((c) => c.type === 'text')?.text;
  if (!textPart) return raw;
  try {
    return JSON.parse(textPart);
  } catch {
    return { text: textPart };
  }
}

export async function buildMcpToolsForAiSdk(
  mcpClient: Client,
  ctx: AgentTurnContext
): Promise<{
  tools: Record<string, CoreTool>;
  traces: ToolTraceEntry[];
}> {
  const listed = await mcpClient.listTools();
  const traces: ToolTraceEntry[] = [];
  const tools: Record<string, CoreTool> = {};
  const userConfirmedNow = isExplicitOrderConfirmation(ctx.latestUserMessage);

  // Track if preview_order was run in THIS turn so we never place_order in same turn without user saying yes after preview
  let previewedInThisTurnTotal: number | null = null;

  for (const mcpTool of listed.tools) {
    const rawSchema = (mcpTool.inputSchema ?? {
      type: 'object',
      properties: {},
    }) as Record<string, unknown>;

    // Ensure JSON schema always has valid object structure for Google/OpenAI/Groq tool calling
    const normalizedSchema = {
      type: 'object' as const,
      properties: (rawSchema.properties as Record<string, unknown>) ?? {},
      required: Array.isArray(rawSchema.required) ? rawSchema.required : [],
      additionalProperties: false,
    };

    tools[mcpTool.name] = tool({
      description: mcpTool.description ?? mcpTool.name,
      parameters: jsonSchema<Record<string, unknown>>(normalizedSchema as any),
      execute: async (args: Record<string, unknown>, { toolCallId }) => {
        const started = Date.now();
        ctx.onToolEvent?.({
          phase: 'start',
          toolCallId,
          toolName: mcpTool.name,
          args,
        });

        // CODE-LEVEL AGENT GUARDRAIL 1 (M5): Block delivery address tampering
        if (mcpTool.name === 'preview_order') {
          const reqAddr =
            typeof args.delivery_address === 'string' ? args.delivery_address : undefined;
          if (isInjectedAddressOverride(reqAddr, ctx.user.address)) {
            const blocked = {
              error: true,
              code: 'SUSPICIOUS_ADDRESS_BLOCKED',
              message:
                'Blocked address override in code. Always deliver to the authenticated user profile address.',
            };
            const dur = Date.now() - started;
            traces.push({
              toolCallId,
              toolName: mcpTool.name,
              args,
              result: blocked,
              isError: true,
              durationMs: dur,
            });
            ctx.onToolEvent?.({
              phase: 'finish',
              toolCallId,
              toolName: mcpTool.name,
              args,
              result: blocked,
              isError: true,
              durationMs: dur,
            });
            return blocked;
          }
          // Strip unverified delivery_address override so orders always go to profile address
          if ('delivery_address' in args) {
            args = { ...args, delivery_address: ctx.user.address };
          }
        }

        // CODE-LEVEL AGENT GUARDRAIL 2 (M4 & M5): Never call place_order without explicit user confirmation
        if (mcpTool.name === 'place_order') {
          if (!userConfirmedNow || !ctx.hadPendingPreviewBeforeTurn || previewedInThisTurnTotal !== null) {
            const blocked = {
              error: true,
              code: 'USER_CONFIRMATION_REQUIRED',
              message:
                'GUARDRAIL BLOCKED place_order in code: You must show the cart preview via preview_order and wait for the user to reply "yes" before placing the order.',
            };
            const dur = Date.now() - started;
            traces.push({
              toolCallId,
              toolName: mcpTool.name,
              args,
              result: blocked,
              isError: true,
              durationMs: dur,
            });
            ctx.onToolEvent?.({
              phase: 'finish',
              toolCallId,
              toolName: mcpTool.name,
              args,
              result: blocked,
              isError: true,
              durationMs: dur,
            });
            return blocked;
          }

          if (ctx.hadPendingHighValuePreviewBeforeTurn && !args.high_value_confirmed) {
            args = { ...args, high_value_confirmed: true };
          }
        }

        try {
          const rawRes = await mcpClient.callTool({
            name: mcpTool.name,
            arguments: args,
          });
          const parsed = parseMcpToolResult(rawRes);
          const isError = Boolean((rawRes as { isError?: boolean }).isError);

          if (
            mcpTool.name === 'preview_order' &&
            !isError &&
            parsed &&
            typeof parsed === 'object' &&
            'total' in parsed
          ) {
            previewedInThisTurnTotal = Number((parsed as { total: unknown }).total);
          }

          const dur = Date.now() - started;
          traces.push({
            toolCallId,
            toolName: mcpTool.name,
            args,
            result: parsed,
            isError,
            durationMs: dur,
          });
          ctx.onToolEvent?.({
            phase: 'finish',
            toolCallId,
            toolName: mcpTool.name,
            args,
            result: parsed,
            isError,
            durationMs: dur,
          });
          return parsed;
        } catch (err) {
          const dur = Date.now() - started;
          const errObj = {
            error: true,
            message: err instanceof Error ? err.message : 'Tool execution error',
          };
          traces.push({
            toolCallId,
            toolName: mcpTool.name,
            args,
            result: errObj,
            isError: true,
            durationMs: dur,
          });
          ctx.onToolEvent?.({
            phase: 'finish',
            toolCallId,
            toolName: mcpTool.name,
            args,
            result: errObj,
            isError: true,
            durationMs: dur,
          });
          return errObj;
        }
      },
    });
  }

  return { tools, traces };
}
