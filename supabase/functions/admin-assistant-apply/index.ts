import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@3";

const json = (body: Record<string, unknown>, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, "Content-Type": "application/json" },
});

const CatalogActionSchema = z.object({
  kind: z.literal("catalog"),
  reviewId: z.string().uuid(),
  categorySlug: z.string().max(120).nullable(),
  serviceSlug: z.string().max(120).nullable(),
  newCategory: z.string().trim().min(1).max(120).nullable(),
  newService: z.string().trim().min(1).max(120).nullable(),
}).strict();

const CommissionActionSchema = z.object({
  kind: z.literal("commission"),
  commissionEnabled: z.boolean(),
  rentCommissionPercent: z.number().finite().min(0).max(100),
  sellCommissionPercent: z.number().finite().min(0).max(100),
}).strict();

const RequestSchema = z.object({ action: z.discriminatedUnion("kind", [CatalogActionSchema, CommissionActionSchema]) }).strict();

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return json({ error: "Admin access is required." }, 401);
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anonKey) return json({ error: "Admin actions are not configured." }, 500);

  const client = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const token = authorization.slice("Bearer ".length);
  const { data: authData, error: authError } = await client.auth.getClaims(token);
  const userId = authData?.claims?.sub;
  if (authError || typeof userId !== "string") return json({ error: "Your sign-in has expired. Please sign in again." }, 401);

  const { data: isAdmin, error: roleError } = await client.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (roleError || isAdmin !== true) return json({ error: "Admin access is required." }, 403);

  let requestBody: unknown;
  try {
    requestBody = await req.json();
  } catch {
    return json({ error: "A valid confirmed action is required." }, 400);
  }
  const parsed = RequestSchema.safeParse(requestBody);
  if (!parsed.success) return json({ error: "This recommendation could not be applied safely." }, 400);

  if (parsed.data.action.kind === "catalog") {
    const action = parsed.data.action;
    const { data: review, error: reviewError } = await client.from("service_name_reviews")
      .select("id,source_category,source_value,status").eq("id", action.reviewId).maybeSingle();
    if (reviewError || !review || review.status !== "pending") {
      return json({ error: "That category review is no longer pending. Refresh the review list." }, 409);
    }

    const { data: catalog, error: catalogError } = await client.from("service_catalog").select("slug,label,parent_slug").limit(300);
    if (catalogError) return json({ error: "The approved catalog could not be checked." }, 500);
    const rows = catalog ?? [];
    const newCategory = action.newCategory?.trim() ?? "";
    const newService = action.newService?.trim() ?? "";
    const category = rows.find((row) => row.slug === action.categorySlug && row.parent_slug === null);
    const validNewCategory = newCategory.length > 0 && action.categorySlug === null && action.serviceSlug === null && newService.length > 0;
    const validExistingCategory = category && (
      newService.length > 0
        ? action.serviceSlug === null && action.newCategory === null
        : rows.some((row) => row.slug === action.serviceSlug && row.parent_slug === category.slug && row.label !== "Other") && action.newCategory === null
    );
    if (!validNewCategory && !validExistingCategory) {
      return json({ error: "That category mapping is not in the approved catalog." }, 400);
    }

    const { error } = await client.rpc("review_other_service_name", {
      _id: action.reviewId,
      _action: "approve",
      _category: action.categorySlug ?? undefined,
      _service: action.serviceSlug ?? undefined,
      _new_category: newCategory || undefined,
      _new_service: newService || undefined,
    });
    if (error) return json({ error: "The category mapping could not be applied. Refresh and review it again." }, 409);
    return json({ ok: true, kind: "catalog" });
  }

  const action = parsed.data.action;
  const { data: current, error: currentError } = await client.from("platform_settings")
    .select("id").eq("singleton", true).maybeSingle();
  if (currentError) return json({ error: "Commission settings were not changed. Refresh and try again." }, 500);
  if (!current) return json({ error: "Commission settings need to be created from Platform Settings first." }, 409);

  const { data: updated, error } = await client.from("platform_settings")
    .update({
      commission_enabled: action.commissionEnabled,
      rent_commission_rate: action.rentCommissionPercent / 100,
      sell_commission_rate: action.sellCommissionPercent / 100,
      updated_at: new Date().toISOString(),
    })
    .eq("singleton", true)
    .select("id")
    .maybeSingle();
  if (error || !updated) return json({ error: "Commission settings were not changed. Refresh and try again." }, 409);
  return json({ ok: true, kind: "commission" });
});