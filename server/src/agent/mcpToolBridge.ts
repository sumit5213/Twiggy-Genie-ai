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

/**
 * Strip heavy metadata from MCP responses before feeding back into the LLM context
 * so Groq free-tier TPM usage stays minimal while UI traces retain full details.
 */
function compactResultForLlm(toolName: string, parsed: unknown): unknown {
  if (!parsed || typeof parsed !== 'object') return parsed;
  const obj = parsed as Record<string, any>;
  if (obj.error) return obj;

  if (toolName === 'search_restaurants' && Array.isArray(obj.restaurants)) {
    return {
      city: obj.city,
      blocked_notice: obj.blocked_matches_notice ?? undefined,
      restaurants: obj.restaurants.slice(0, 4).map((r: any) => ({
        id: r.id,
        name: r.name,
        cuisine: r.cuisine,
        open: r.is_open,
        rating: r.rating,
        eta: r.estimated_eta_minutes,
        dishes: (r.sample_safe_dishes ?? []).slice(0, 3).map((d: any) => ({
          id: d.id,
          name: d.name,
          price: d.price,
          spice: d.spice_level,
          eta: d.eta_minutes,
          veg: d.veg_type,
          jain: d.jain_friendly || undefined,
        })),
      })),
    };
  }

  if (toolName === 'get_menu' && Array.isArray(obj.dishes)) {
    return {
      restaurant: obj.restaurant
        ? {
            id: obj.restaurant.id,
            name: obj.restaurant.name,
            open: obj.restaurant.is_open,
            travel_min: obj.restaurant.travel_minutes,
          }
        : undefined,
      blocked_reasons: obj.blocked_reasons_summary?.length
        ? obj.blocked_reasons_summary
        : undefined,
      dishes: obj.dishes.slice(0, 8).map((d: any) => ({
        id: d.id,
        name: d.name,
        price: d.price,
        spice: d.spice_level,
        eta: d.eta_minutes,
        veg: d.veg_type,
        jain: d.jain_friendly || undefined,
        safe: d.safe_for_user,
        blocked: d.blocked_reasons?.length ? d.blocked_reasons : undefined,
      })),
    };
  }

  if (toolName === 'add_to_cart' && obj.cart) {
    return {
      message: obj.message,
      restaurant: obj.cart.restaurant_name,
      total: obj.cart.total,
      eta: obj.cart.eta_minutes,
      gt_2000: obj.cart.requires_high_value_confirm || undefined,
      items: (obj.cart.items ?? []).map((i: any) => ({
        id: i.dish_id,
        name: i.dish_name,
        qty: i.quantity,
        price: i.unit_price,
      })),
    };
  }

  if (toolName === 'view_cart') {
    return {
      restaurant: obj.restaurant_name,
      total: obj.total,
      eta: obj.eta_minutes,
      items: (obj.items ?? []).map((i: any) => ({
        id: i.dish_id,
        name: i.dish_name,
        qty: i.quantity,
        price: i.unit_price,
      })),
    };
  }

  if (toolName === 'preview_order') {
    return {
      confirmation_id: obj.confirmation_id,
      restaurant: obj.restaurant_name,
      subtotal: obj.subtotal,
      delivery_fee: obj.delivery_fee,
      taxes: obj.taxes,
      total: obj.total,
      eta: obj.eta_minutes,
      address: obj.delivery_address,
      requires_high_value_confirm: obj.requires_high_value_confirm,
      items: (obj.items ?? []).map((i: any) => ({
        name: i.dish_name,
        qty: i.quantity,
        line_total: i.line_total,
      })),
    };
  }

  if (toolName === 'place_order' || toolName === 'track_order') {
    return {
      id: obj.id,
      status: obj.status,
      restaurant: obj.restaurant_name,
      total: obj.total,
      eta: obj.eta_minutes,
      address: obj.delivery_address,
    };
  }

  return parsed;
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
        let execArgs = args;
        if (mcpTool.name === 'search_restaurants' && execArgs.limit === undefined) {
          execArgs = { ...execArgs, limit: 4 };
        }

        ctx.onToolEvent?.({
          phase: 'start',
          toolCallId,
          toolName: mcpTool.name,
          args: execArgs,
        });

        // CODE-LEVEL AGENT GUARDRAIL 1 (M5): Block delivery address tampering
        if (mcpTool.name === 'preview_order') {
          const reqAddr =
            typeof execArgs.delivery_address === 'string'
              ? execArgs.delivery_address
              : undefined;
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
              args: execArgs,
              result: blocked,
              isError: true,
              durationMs: dur,
            });
            ctx.onToolEvent?.({
              phase: 'finish',
              toolCallId,
              toolName: mcpTool.name,
              args: execArgs,
              result: blocked,
              isError: true,
              durationMs: dur,
            });
            return blocked;
          }
          if ('delivery_address' in execArgs) {
            execArgs = { ...execArgs, delivery_address: ctx.user.address };
          }
        }

        // CODE-LEVEL AGENT GUARDRAIL 2 (M4 & M5): Never call place_order without explicit user confirmation
        if (mcpTool.name === 'place_order') {
          if (
            !userConfirmedNow ||
            !ctx.hadPendingPreviewBeforeTurn ||
            previewedInThisTurnTotal !== null
          ) {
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
              args: execArgs,
              result: blocked,
              isError: true,
              durationMs: dur,
            });
            ctx.onToolEvent?.({
              phase: 'finish',
              toolCallId,
              toolName: mcpTool.name,
              args: execArgs,
              result: blocked,
              isError: true,
              durationMs: dur,
            });
            return blocked;
          }

          if (ctx.hadPendingHighValuePreviewBeforeTurn && !execArgs.high_value_confirmed) {
            execArgs = { ...execArgs, high_value_confirmed: true };
          }
        }

        try {
          const rawRes = await mcpClient.callTool({
            name: mcpTool.name,
            arguments: execArgs,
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
            args: execArgs,
            result: parsed,
            isError,
            durationMs: dur,
          });
          ctx.onToolEvent?.({
            phase: 'finish',
            toolCallId,
            toolName: mcpTool.name,
            args: execArgs,
            result: parsed,
            isError,
            durationMs: dur,
          });
          return isError ? parsed : compactResultForLlm(mcpTool.name, parsed);
        } catch (err) {
          const dur = Date.now() - started;
          const errObj = {
            error: true,
            message: err instanceof Error ? err.message : 'Tool execution error',
          };
          traces.push({
            toolCallId,
            toolName: mcpTool.name,
            args: execArgs,
            result: errObj,
            isError: true,
            durationMs: dur,
          });
          ctx.onToolEvent?.({
            phase: 'finish',
            toolCallId,
            toolName: mcpTool.name,
            args: execArgs,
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
