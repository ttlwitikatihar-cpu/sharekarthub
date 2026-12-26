import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import {
  GatewayError,
  streamResponse,
  type ResponsesRequest,
} from "npm:@lovable.dev/ai-gateway@0.4.1";
import type {} from "./ai-gateway/models.d.ts";

export { corsHeaders };

export const jsonResponse = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

export type AssistantContext = {
  client: SupabaseClient;
  userId: string;
};

export async function authenticateRequest(
  req: Request,
): Promise<AssistantContext | Response> {
  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return jsonResponse({ error: "Please sign in to use the assistant." }, 401);
  }

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anonKey) {
    return jsonResponse({ error: "The assistant is not configured." }, 500);
  }

  const token = authorization.slice("Bearer ".length);
  const client = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data, error } = await client.auth.getClaims(token);
  const userId = data?.claims?.sub;
  if (error || typeof userId !== "string") {
    return jsonResponse({ error: "Your sign-in has expired. Please sign in again." }, 401);
  }

  return { client, userId };
}

export async function requireAdmin(
  context: AssistantContext,
): Promise<boolean> {
  const { data, error } = await context.client.rpc("has_role", {
    _user_id: context.userId,
    _role: "admin",
  });
  return !error && data === true;
}

export class AssistantRefusalError extends Error {
  constructor() {
    super("The assistant declined this request.");
    this.name = "AssistantRefusalError";
  }
}

export function safeAssistantError(error: unknown): string {
  if (error instanceof AssistantRefusalError) {
    return "I can’t help with that request. Please ask about ShareKart or marketplace listings.";
  }
  if (error instanceof GatewayError) {
    if (error.code === "payment_required") {
      return "The assistant is temporarily unavailable because project AI credits are needed.";
    }
    if (error.code === "rate_limited") {
      return "The assistant is busy right now. Please wait a moment before asking again.";
    }
    if (error.code === "permission_denied" || error.code === "authentication_error") {
      return "The assistant is temporarily unavailable because access could not be confirmed.";
    }
    if (error.code === "request_rejected") {
      return "The assistant could not process that request. Please try asking it another way.";
    }
  }
  return "The assistant could not finish this response. Your question is still here; please try again.";
}

export type AssistantEventSender = (name: string, payload: unknown) => void;

export function assistantEventStream(
  req: Request,
  run: (emit: AssistantEventSender, signal: AbortSignal) => Promise<void>,
): Response {
  const aborter = new AbortController();
  const encoder = new TextEncoder();
  let closed = false;
  let cancelled = false;
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;

  const abortFromRequest = () => aborter.abort();
  req.signal.addEventListener("abort", abortFromRequest, { once: true });

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      const emit: AssistantEventSender = (name, payload) => {
        if (closed || cancelled) return;
        const frame = `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`;
        controller.enqueue(encoder.encode(frame));
      };

      void run(emit, aborter.signal)
        .catch((error: unknown) => {
          if (error instanceof GatewayError) {
            console.error("ShareKart assistant gateway failure", {
              code: error.code,
              httpStatus: error.httpStatus,
              outcome: error.outcome,
              ids: error.ids,
              remote: error.remote,
            });
          }
          emit("error", { message: safeAssistantError(error) });
        })
        .finally(() => {
          if (!closed && !cancelled) {
            closed = true;
            controller.close();
          }
          req.signal.removeEventListener("abort", abortFromRequest);
        });
    },
    cancel() {
      cancelled = true;
      closed = true;
      aborter.abort();
      req.signal.removeEventListener("abort", abortFromRequest);
    },
  });

  void streamController;
  return new Response(body, {
    headers: {
      ...corsHeaders,
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function collectStructuredResponse(
  payload: ResponsesRequest,
  emitDelta: (delta: string) => void,
  signal: AbortSignal,
): Promise<string> {
  const stream = await streamResponse(payload, { signal });
  let output = "";
  let refusal = "";
  let completed = false;

  for await (const event of stream) {
    if (event.type === "response.output_text.delta") {
      output += event.delta;
      emitDelta(event.delta);
    } else if (event.type === "response.output_text.done" && output.length === 0) {
      output = event.text;
      if (output) emitDelta(output);
    } else if (event.type === "response.refusal.delta") {
      refusal += event.delta;
    } else if (event.type === "response.completed") {
      completed = true;
      const refusalText = event.response.output
        .flatMap((item) => item.type === "message" ? item.content : [])
        .filter((part) => part.type === "refusal")
        .map((part) => part.refusal)
        .join("");
      refusal += refusalText;
    }
  }

  if (refusal) throw new AssistantRefusalError();
  if (!completed) throw new Error("Assistant response did not complete.");
  if (!output) throw new Error("Assistant response was empty.");
  return output;
}