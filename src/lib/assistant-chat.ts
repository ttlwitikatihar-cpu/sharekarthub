import type { UIMessage } from "ai";
import { z } from "zod";

export interface PublicListingResult {
  id: string;
  title: string;
  description: string;
  price: number | null;
  category: string;
  listing_type: string;
  location: string;
  status: string;
  image_url: string | null;
}

const PublicListingResultSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  description: z.string(),
  price: z.number().nullable(),
  category: z.string(),
  listing_type: z.string(),
  location: z.string(),
  status: z.string(),
  image_url: z.string().url().nullable(),
}).strict();

export interface HelperMessageMetadata {
  listings: PublicListingResult[];
}

export type HelperMessage = UIMessage<HelperMessageMetadata>;
export type AdminAssistantMessage = UIMessage<AdminAssistantMetadata>;

export interface AdminAssistantMetadata {
  proposal?: AdminProposal;
  applied?: boolean;
}

export type AdminProposalKind = AdminProposal["kind"];

type TextMessagePart = Extract<UIMessage["parts"][number], { type: "text" }>;
type TextParts = [TextMessagePart];

const TextPartSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
  state: z.enum(["streaming", "done"]).optional(),
}).strict();

const HelperMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  parts: z.array(TextPartSchema).min(1),
  metadata: z.object({ listings: z.array(PublicListingResultSchema) }).strict().optional(),
}).strict();

const AdminProposalFields = {
  summary: z.string().min(1).max(600),
  review_id: z.string().uuid().nullable(),
  category_slug: z.string().max(120).nullable(),
  service_slug: z.string().max(120).nullable(),
  new_category: z.string().max(120).nullable(),
  new_service: z.string().max(120).nullable(),
  commission_enabled: z.boolean().nullable(),
  rent_commission_percent: z.number().min(0).max(100).nullable(),
  sell_commission_percent: z.number().min(0).max(100).nullable(),
};

export const AdminProposalSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("none"),
    summary: AdminProposalFields.summary,
    review_id: z.null(),
    category_slug: z.null(),
    service_slug: z.null(),
    new_category: z.null(),
    new_service: z.null(),
    commission_enabled: z.null(),
    rent_commission_percent: z.null(),
    sell_commission_percent: z.null(),
  }).strict(),
  z.object({
    kind: z.literal("catalog"),
    ...AdminProposalFields,
    review_id: z.string().uuid(),
    commission_enabled: z.null(),
    rent_commission_percent: z.null(),
    sell_commission_percent: z.null(),
  }).strict(),
  z.object({
    kind: z.literal("commission"),
    ...AdminProposalFields,
    review_id: z.null(),
    category_slug: z.null(),
    service_slug: z.null(),
    new_category: z.null(),
    new_service: z.null(),
    commission_enabled: z.boolean(),
    rent_commission_percent: z.number().min(0).max(100),
    sell_commission_percent: z.number().min(0).max(100),
  }).strict(),
]);

export type AdminProposal = z.infer<typeof AdminProposalSchema>;

export const AdminAssistantReplySchema = z.object({
  answer: z.string().min(1).max(12000),
  proposal: AdminProposalSchema,
}).strict();

const AdminMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  parts: z.array(TextPartSchema).min(1),
  metadata: z.object({
    proposal: AdminProposalSchema.optional(),
    applied: z.boolean().optional(),
  }).strict().optional(),
}).strict();

const HelperMessagesSchema = z.array(HelperMessageSchema).max(36);
const AdminMessagesSchema = z.array(AdminMessageSchema).max(36);

export const SHOPPER_HISTORY_KEY = "sharekart-guide-messages-v1";
export const ADMIN_HISTORY_PREFERENCE_KEY = "sharekart-admin-ai-remember-v1";

export function helperHistoryKey(userId: string): string {
  return `${SHOPPER_HISTORY_KEY}:${userId}`;
}

export function adminHistoryKey(userId: string): string {
  return `sharekart-admin-ai-messages-v1:${userId}`;
}

export function getMessageText(message: UIMessage): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
}

export function createTextMessage<Metadata = undefined>(
  role: "user" | "assistant",
  text: string,
  metadata?: Metadata,
): UIMessage<Metadata extends undefined ? never : Metadata> {
  return {
    id: crypto.randomUUID(),
    role,
    parts: [{ type: "text", text, state: "done" }] as TextParts,
    ...(metadata === undefined ? {} : { metadata }),
  } as UIMessage<Metadata extends undefined ? never : Metadata>;
}

export function readHelperMessages(key = SHOPPER_HISTORY_KEY): HelperMessage[] {
  if (typeof window === "undefined") return [];
  try {
    const stored = window.localStorage.getItem(key);
    if (!stored) return [];
    const parsed: unknown = JSON.parse(stored);
    const validated = HelperMessagesSchema.safeParse(parsed);
    if (!validated.success) return [];
    return validated.data.map((message): HelperMessage => ({
      id: message.id ?? "",
      role: message.role ?? "assistant",
      parts: (message.parts ?? []).map((part) => ({
        type: "text",
        text: part.text ?? "",
        ...(part.state ? { state: part.state } : {}),
      })),
      ...(message.metadata ? {
        metadata: {
          listings: (message.metadata.listings ?? []).map((listing) => ({
            id: listing.id ?? "",
            title: listing.title ?? "",
            description: listing.description ?? "",
            price: listing.price ?? null,
            category: listing.category ?? "",
            listing_type: listing.listing_type ?? "",
            location: listing.location ?? "",
            status: listing.status ?? "",
            image_url: listing.image_url ?? null,
          })),
        },
      } : {}),
    }));
  } catch {
    return [];
  }
}

export function saveHelperMessages(messages: HelperMessage[], key = SHOPPER_HISTORY_KEY): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(messages.slice(-36)));
  } catch {
    // Keep the active chat usable if browser storage is unavailable or full.
  }
}

export function readAdminRememberPreference(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(ADMIN_HISTORY_PREFERENCE_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveAdminRememberPreference(remember: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ADMIN_HISTORY_PREFERENCE_KEY, remember ? "true" : "false");
  } catch {
    // The preference remains available for the current page even without storage.
  }
}

export function readAdminMessages(key: string): AdminAssistantMessage[] {
  if (typeof window === "undefined") return [];
  try {
    const stored = window.localStorage.getItem(key);
    if (!stored) return [];
    const parsed: unknown = JSON.parse(stored);
    const validated = AdminMessagesSchema.safeParse(parsed);
    if (!validated.success) return [];
    return validated.data.map((message): AdminAssistantMessage => ({
      id: message.id ?? "",
      role: message.role ?? "assistant",
      parts: (message.parts ?? []).map((part) => ({
        type: "text",
        text: part.text ?? "",
        ...(part.state ? { state: part.state } : {}),
      })),
      ...(message.metadata ? {
        metadata: {
          ...(message.metadata.proposal ? { proposal: message.metadata.proposal as AdminProposal } : {}),
          ...(message.metadata.applied === undefined ? {} : { applied: message.metadata.applied }),
        },
      } : {}),
    }));
  } catch {
    return [];
  }
}

export function saveAdminMessages(key: string, messages: AdminAssistantMessage[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(messages.slice(-36)));
  } catch {
    // The active chat remains usable if browser storage is unavailable or full.
  }
}

export function removeAdminMessages(key: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // The preference can still be turned off for the current page.
  }
}

export async function readAssistantEventStream(
  response: Response,
  onEvent: (name: string, payload: unknown) => void,
): Promise<void> {
  if (!response.body) throw new Error("The assistant stream is empty.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const dispatch = (frame: string) => {
    const lines = frame.replace(/\r/g, "").split("\n");
    const name = lines.find((line) => line.startsWith("event:"))?.slice(6).trim() ?? "message";
    const data = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
    if (data) onEvent(name, JSON.parse(data) as unknown);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = /\r?\n\r?\n/.exec(buffer);
      while (boundary?.index !== undefined) {
        const index = boundary.index;
        const length = boundary[0].length;
        dispatch(buffer.slice(0, index));
        buffer = buffer.slice(index + length);
        boundary = /\r?\n\r?\n/.exec(buffer);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) dispatch(buffer);
  } finally {
    reader.releaseLock();
  }
}

export function extractStreamingJsonString(source: string, key: string): string | undefined {
  const marker = `"${key}"`;
  const keyIndex = source.indexOf(marker);
  if (keyIndex < 0) return undefined;
  let start = keyIndex + marker.length;
  while (start < source.length && /\s/.test(source[start] ?? "")) start += 1;
  if (source[start] !== ":") return undefined;
  start += 1;
  while (start < source.length && /\s/.test(source[start] ?? "")) start += 1;
  if (source[start] !== '"') return undefined;
  start += 1;

  let end = start;
  let escaped = false;
  for (; end < source.length; end += 1) {
    const character = source[end];
    if (escaped) escaped = false;
    else if (character === "\\") escaped = true;
    else if (character === '"') break;
  }

  try {
    return JSON.parse(`"${source.slice(start, end)}"`) as string;
  } catch {
    return undefined;
  }
}