import { z } from "npm:zod@3";
import type { ResponsesRequest } from "npm:@lovable.dev/ai-gateway";
import type {} from "../_shared/ai-gateway/models.d.ts";
import {
  assistantEventStream,
  authenticateRequest,
  collectStructuredResponse,
  corsHeaders,
  jsonResponse,
  requireAdmin,
} from "../_shared/assistant-common.ts";

const TurnSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().trim().min(1).max(3000),
}).strict();

const RequestSchema = z.object({
  messages: z.array(TurnSchema).min(1).max(16),
}).strict().superRefine((value, ctx) => {
  if (value.messages[value.messages.length - 1]?.role !== "user") {
    ctx.addIssue({ code: "custom", message: "The last message must be from the user." });
  }
});

const ReplySchema = z.object({
  answer: z.string().min(1).max(12000),
  proposal: z.object({
    kind: z.enum(["none", "catalog", "commission"]),
    summary: z.string().min(1).max(600),
    review_id: z.string().uuid().nullable(),
    category_slug: z.string().max(120).nullable(),
    service_slug: z.string().max(120).nullable(),
    new_category: z.string().max(120).nullable(),
    new_service: z.string().max(120).nullable(),
    commission_enabled: z.boolean().nullable(),
    rent_commission_percent: z.number().min(0).max(100).nullable(),
    sell_commission_percent: z.number().min(0).max(100).nullable(),
  }).strict(),
}).strict();

type AdminReply = z.infer<typeof ReplySchema>;
type CatalogRow = { slug: string; label: string; parent_slug: string | null };
type ReviewRow = { id: string; source_category: string; source_value: string; status: string; created_at: string };

function validProposal(reply: AdminReply, reviews: ReviewRow[], catalog: CatalogRow[]): boolean {
  const proposal = reply.proposal;
  if (proposal.kind === "none") {
    return proposal.review_id === null && proposal.category_slug === null && proposal.service_slug === null &&
      proposal.new_category === null && proposal.new_service === null && proposal.commission_enabled === null &&
      proposal.rent_commission_percent === null && proposal.sell_commission_percent === null;
  }
  if (proposal.kind === "commission") {
    return proposal.commission_enabled !== null && proposal.rent_commission_percent !== null &&
      proposal.sell_commission_percent !== null && proposal.review_id === null && proposal.category_slug === null &&
      proposal.service_slug === null && proposal.new_category === null && proposal.new_service === null;
  }

  const review = reviews.find((row) => row.id === proposal.review_id && row.status === "pending");
  if (!review || proposal.commission_enabled !== null || proposal.rent_commission_percent !== null || proposal.sell_commission_percent !== null) return false;

  const newCategory = proposal.new_category?.trim() ?? "";
  const newService = proposal.new_service?.trim() ?? "";
  if (newCategory) {
    return proposal.category_slug === null && proposal.service_slug === null && newService.length > 0;
  }

  const category = catalog.find((row) => row.slug === proposal.category_slug && row.parent_slug === null);
  if (!category) return false;
  if (newService) return proposal.service_slug === null;
  return catalog.some((row) => row.slug === proposal.service_slug && row.parent_slug === category.slug && row.label !== "Other");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  const context = await authenticateRequest(req);
  if (context instanceof Response) return context;
  if (!await requireAdmin(context)) return jsonResponse({ error: "Admin access is required." }, 403);

  return assistantEventStream(req, async (emit, signal) => {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      emit("error", { message: "A valid chat message is required." });
      return;
    }
    const parsed = RequestSchema.safeParse(body);
    if (!parsed.success) {
      emit("error", { message: "Please send a shorter, valid message." });
      return;
    }

    const [reviewsResult, catalogResult, settingsResult] = await Promise.all([
      context.client.from("service_name_reviews")
        .select("id,source_category,source_value,status,created_at")
        .eq("status", "pending").order("created_at", { ascending: false }).limit(15),
      context.client.from("service_catalog").select("slug,label,parent_slug").limit(200),
      context.client.from("platform_settings")
        .select("commission_enabled,rent_commission_rate,sell_commission_rate")
        .eq("singleton", true).maybeSingle(),
    ]);
    if (reviewsResult.error || catalogResult.error || settingsResult.error) {
      emit("error", { message: "Admin recommendations could not be loaded." });
      return;
    }

    const reviews = (reviewsResult.data ?? []) as ReviewRow[];
    const catalog = (catalogResult.data ?? []) as CatalogRow[];
    const settings = settingsResult.data;
    const currentSettings = settings ? {
      commission_enabled: settings.commission_enabled,
      rent_commission_percent: Number(settings.rent_commission_rate) * 100,
      sell_commission_percent: Number(settings.sell_commission_rate) * 100,
    } : null;

    const history = parsed.data.messages.map((message) => message.role === "assistant"
      ? { role: "assistant" as const, content: [{ type: "output_text" as const, text: message.content }] }
      : { role: "user" as const, content: message.content });
    const payload = {
      model: "openai/gpt-6-astra",
      instructions: [
        "You are the ShareKart admin operations assistant. Give concise, practical advice using only the supplied admin catalog and settings context.",
        "You may recommend only one of two actions: mapping a pending Other service review to an existing/new catalog entry, or changing the platform commission settings. Never execute an action yourself; the admin must review and confirm it in the interface.",
        "Only propose a catalog mapping for a review in the pending review list, using its exact review_id. Use category_slug/service_slug only from the supplied catalog. For a new category, leave category_slug and service_slug null and provide both new_category and new_service. For a new service in an existing category, provide category_slug, leave service_slug null, and provide new_service.",
        "Only propose commission changes when the admin explicitly asks. Rates are percentages from 0 to 100. Preserve any setting the admin did not ask to change by using its current value. Never change accounts, listings, orders, reports, authentication, security controls, database structure, source code, or website layout.",
        "If asked to make arbitrary website/code changes, explain that code and layout changes require the normal reviewed build and publishing process, and do not create a proposal.",
        `Current commission settings: ${JSON.stringify(currentSettings)}. Pending Other service reviews: ${JSON.stringify(reviews)}. Approved service catalog: ${JSON.stringify(catalog)}.`,
        "Return a JSON object matching the required response schema. For no action, use kind=none and set every action field to null.",
      ].join("\n"),
      input: history,
      max_output_tokens: 1500,
      text: {
        format: {
          type: "json_schema" as const,
          name: "sharekart_admin_reply",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              answer: { type: "string" },
              proposal: {
                type: "object",
                additionalProperties: false,
                properties: {
                  kind: { type: "string", enum: ["none", "catalog", "commission"] },
                  summary: { type: "string" },
                  review_id: { type: ["string", "null"] },
                  category_slug: { type: ["string", "null"] },
                  service_slug: { type: ["string", "null"] },
                  new_category: { type: ["string", "null"] },
                  new_service: { type: ["string", "null"] },
                  commission_enabled: { type: ["boolean", "null"] },
                  rent_commission_percent: { type: ["number", "null"] },
                  sell_commission_percent: { type: ["number", "null"] },
                },
                required: ["kind", "summary", "review_id", "category_slug", "service_slug", "new_category", "new_service", "commission_enabled", "rent_commission_percent", "sell_commission_percent"],
              },
            },
            required: ["answer", "proposal"],
          },
        },
      },
    } satisfies ResponsesRequest;

    const output = await collectStructuredResponse(payload, (delta) => emit("delta", { delta }), signal);
    const decoded = ReplySchema.safeParse(JSON.parse(output));
    if (!decoded.success) throw new Error("Assistant response could not be validated.");
    const reply = decoded.data;

    if (!validProposal(reply, reviews, catalog)) {
      reply.proposal = {
        kind: "none",
        summary: "",
        review_id: null,
        category_slug: null,
        service_slug: null,
        new_category: null,
        new_service: null,
        commission_enabled: null,
        rent_commission_percent: null,
        sell_commission_percent: null,
      };
      reply.answer = `${reply.answer}\n\nI couldn’t validate that recommendation against the current admin records, so nothing can be applied.`;
    }
    emit("done", reply);
  });
});