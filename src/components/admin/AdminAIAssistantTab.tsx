import { useEffect, useRef, useState } from "react";
import type { ChatStatus } from "ai";
import { Bot, Check, CircleHelp, PackageSearch, Tag, UserRound } from "lucide-react";
import { z } from "zod";
import { useQueryClient } from "@tanstack/react-query";
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import {
  PromptInput,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
} from "@/components/ai-elements/prompt-input";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import {
  AdminAssistantReplySchema,
  adminHistoryKey,
  createTextMessage,
  extractStreamingJsonString,
  getMessageText,
  readAdminMessages,
  readAdminRememberPreference,
  readAssistantEventStream,
  removeAdminMessages,
  saveAdminMessages,
  saveAdminRememberPreference,
  type AdminAssistantMessage,
  type AdminProposal,
} from "@/lib/assistant-chat";

const DeltaSchema = z.object({ delta: z.string() }).strict();
const ErrorSchema = z.object({ message: z.string() }).strict();
const ApplyResponseSchema = z.object({ ok: z.literal(true), kind: z.enum(["catalog", "commission"]) }).strict();

const formatPercent = (value: number | null) => `${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(value ?? 0)}%`;

const AdminProposalCard = ({
  proposal,
  applied,
  onReview,
}: {
  proposal: AdminProposal;
  applied: boolean;
  onReview: (proposal: AdminProposal) => void;
}) => {
  if (proposal.kind === "none") return null;
  const isCatalog = proposal.kind === "catalog";

  return (
    <article className="mt-3 max-w-xl rounded-md border border-primary/30 bg-primary/5 p-4">
      <div className="mb-2 flex items-center gap-2">
        {isCatalog ? <Tag className="h-4 w-4 text-primary" /> : <CircleHelp className="h-4 w-4 text-primary" />}
        <Badge variant="secondary">{isCatalog ? "Catalog mapping" : "Commission settings"}</Badge>
        {applied && <Badge className="gap-1"><Check className="h-3 w-3" />Applied</Badge>}
      </div>
      <p className="text-sm font-medium">{proposal.summary}</p>
      {!isCatalog && (
        <div className="mt-3 flex flex-wrap gap-2 text-xs text-muted-foreground">
          <span>{proposal.commission_enabled ? "Commission on" : "Commission off"}</span>
          <span>Rent {formatPercent(proposal.rent_commission_percent)}</span>
          <span>Sale {formatPercent(proposal.sell_commission_percent)}</span>
        </div>
      )}
      {isCatalog && (
        <p className="mt-2 text-xs text-muted-foreground">
          {proposal.new_category
            ? `Create “${proposal.new_category}” and “${proposal.new_service ?? ""}”.`
            : `${proposal.new_service ? `Add “${proposal.new_service}”` : `Map to “${proposal.service_slug ?? "service"}”`} under “${proposal.category_slug ?? "category"}”.`}
        </p>
      )}
      {!applied && <Button type="button" size="sm" className="mt-4 gap-2" onClick={() => onReview(proposal)}>Review change</Button>}
    </article>
  );
};

const AdminAIAssistantTab = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const userId = user?.id ?? "";
  const historyKey = adminHistoryKey(userId);
  const [remember, setRemember] = useState(readAdminRememberPreference);
  const [messages, setMessages] = useState<AdminAssistantMessage[]>(() => readAdminRememberPreference() ? readAdminMessages(historyKey) : []);
  const [status, setStatus] = useState<ChatStatus>("ready");
  const [proposalToConfirm, setProposalToConfirm] = useState<AdminProposal | null>(null);
  const [applying, setApplying] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const updateHistory = (next: AdminAssistantMessage[]) => {
    const bounded = next.slice(-36);
    setMessages(bounded);
    if (remember) saveAdminMessages(historyKey, bounded);
  };

  const changeRemember = (enabled: boolean) => {
    setRemember(enabled);
    saveAdminRememberPreference(enabled);
    if (enabled) saveAdminMessages(historyKey, messages.filter(m => getMessageText(m)));
    else removeAdminMessages(historyKey);
  };

  const sendMessage = async ({ text }: { text: string }) => {
    const content = text.trim();
    if (!content || !user || status === "submitted" || status === "streaming") return;

    const userMessage = createTextMessage("user", content);
    const submitted = [...messages, userMessage].slice(-36);
    setMessages(submitted);
    if (remember) saveAdminMessages(historyKey, submitted);

    const assistantId = crypto.randomUUID();
    const placeholder: AdminAssistantMessage = {
      id: assistantId,
      role: "assistant",
      parts: [{ type: "text", text: "", state: "streaming" }],
    };
    setMessages([...submitted, placeholder]);
    setStatus("submitted");
    const controller = new AbortController();
    controllerRef.current = controller;
    let outputBuffer = "";
    let partialAnswer = "";
    const finalReply: { value: { answer: string; proposal: AdminProposal } | null } = { value: null };
    let streamError: string | null = null;

    const updateDraft = (value: string) => {
      setMessages((current) => current.map((message) => message.id === assistantId
        ? { ...message, parts: [{ type: "text", text: value, state: "streaming" }] }
        : message));
    };

    try {
      const { data, error } = await supabase.functions.invoke<unknown>("admin-assistant", {
        body: {
          messages: submitted.slice(-16).map((message) => ({ role: message.role, content: getMessageText(message) })),
        },
        signal: controller.signal,
      });
      if (error) throw new Error("The admin assistant could not start. Please try again.");
      const response = data instanceof Response
        ? data
        : data && typeof data === "object" && "body" in data && data.body instanceof ReadableStream
          ? new Response(data.body)
          : null;
      if (!response?.ok) throw new Error("The admin assistant response was unavailable.");

      await readAssistantEventStream(response, (name, payload) => {
        if (name === "delta") {
          const parsed = DeltaSchema.safeParse(payload);
          if (!parsed.success) return;
          setStatus("streaming");
          outputBuffer += parsed.data.delta;
          partialAnswer = extractStreamingJsonString(outputBuffer, "answer") ?? partialAnswer;
          if (partialAnswer) updateDraft(partialAnswer);
        } else if (name === "done") {
          const parsed = AdminAssistantReplySchema.safeParse(payload);
          if (parsed.success && typeof parsed.data.answer === "string" && parsed.data.proposal) {
            finalReply.value = {
              answer: parsed.data.answer,
              proposal: parsed.data.proposal as AdminProposal,
            };
          }
        } else if (name === "error") {
          const parsed = ErrorSchema.safeParse(payload);
          streamError = parsed.success ? parsed.data.message : "The admin assistant could not finish this response.";
        }
      });

      if (streamError) throw new Error(streamError);
      if (!finalReply.value) throw new Error("The admin assistant response could not be validated. No changes were made.");
      const reply = finalReply.value;
      const metadata = reply.proposal.kind === "none" ? undefined : { proposal: reply.proposal };
      const completed = createTextMessage("assistant", reply.answer, metadata);
      updateHistory([...submitted, completed]);
      setStatus("ready");
      document.getElementById("admin-ai-composer")?.focus();
    } catch (error) {
      const stopped = controller.signal.aborted;
      const answer = stopped
        ? `${partialAnswer ? `${partialAnswer}\n\n` : ""}Response stopped. You can continue with another question.`
        : `${partialAnswer ? `${partialAnswer}\n\n` : ""}${error instanceof Error ? error.message : "The admin assistant could not finish this response."}`;
      const completed = createTextMessage("assistant", answer);
      updateHistory([...submitted, completed]);
      setStatus(stopped ? "ready" : "error");
      if (!stopped) toast({ title: "Admin assistant unavailable", description: answer, variant: "destructive" });
    } finally {
      controllerRef.current = null;
      document.getElementById("admin-ai-composer")?.focus();
    }
  };

  const applyProposal = async () => {
    if (!proposalToConfirm || applying) return;
    const proposal = proposalToConfirm;
    const action = proposal.kind === "catalog"
      ? {
          kind: "catalog" as const,
          reviewId: proposal.review_id,
          categorySlug: proposal.category_slug,
          serviceSlug: proposal.service_slug,
          newCategory: proposal.new_category,
          newService: proposal.new_service,
        }
      : proposal.kind === "commission"
        ? {
            kind: "commission" as const,
            commissionEnabled: proposal.commission_enabled,
            rentCommissionPercent: proposal.rent_commission_percent,
            sellCommissionPercent: proposal.sell_commission_percent,
          }
        : null;
    if (!action) return;

    setApplying(true);
    const { data, error } = await supabase.functions.invoke<unknown>("admin-assistant-apply", { body: { action } });
    const applied = !error && ApplyResponseSchema.safeParse(data).success;
    setApplying(false);
    if (!applied) {
      toast({ title: "Change not applied", description: error ? "Refresh the admin panel and try again." : "The server did not confirm the change.", variant: "destructive" });
      return;
    }

    const next = messages.map((message) => message.metadata?.proposal === proposal
      ? { ...message, metadata: { ...message.metadata, applied: true } }
      : message);
    updateHistory(next);
    await Promise.all(["platform-settings", "admin-name-reviews", "service-catalog", "listings", "listing", "admin-listings"].map(key => queryClient.invalidateQueries({ queryKey: [key] })));
    setProposalToConfirm(null);
    toast({ title: "Recommendation applied" });
  };

  const stop = () => controllerRef.current?.abort();

  return (
    <section className="flex min-h-[32rem] flex-col">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-md bg-primary/10 text-primary"><Bot className="h-5 w-5" /></div>
          <div>
            <p className="text-xs font-semibold uppercase text-muted-foreground">ShareKart operations</p>
            <h2 className="text-lg font-bold">Admin assistant</h2>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Remember conversation</span>
          <Switch checked={remember} onCheckedChange={changeRemember} aria-label="Remember admin conversation in this browser" />
        </div>
      </header>
      <p className="mb-2 text-xs text-muted-foreground">Catalog and commission suggestions only. Each change needs your confirmation; site code and layout changes stay in the normal review process.</p>

      <Conversation className="min-h-[21rem] flex-1 border-x-0 bg-transparent">
        <ConversationContent className="mx-auto w-full max-w-4xl gap-6 px-1 py-5 sm:px-4">
          {messages.length === 0 ? (
            <ConversationEmptyState title="What should I review?" description="Ask about pending category names or current commission settings." icon={<PackageSearch className="h-8 w-8 text-primary" />} />
          ) : messages.map((message) => {
            const assistant = message.role === "assistant";
            const text = getMessageText(message);
            return (
              <Message key={message.id} from={message.role} className="max-w-full">
                <div className={`flex items-center gap-2 text-xs font-medium ${assistant ? "text-primary" : "text-muted-foreground"}`}>
                  {assistant ? <Bot className="h-4 w-4" /> : <UserRound className="h-4 w-4" />}
                  {assistant ? "ShareKart Admin Guide" : "You"}
                </div>
                {text && <MessageContent className={assistant ? "" : "group-[.is-user]:bg-primary group-[.is-user]:text-primary-foreground"}><MessageResponse>{text}</MessageResponse></MessageContent>}
                {assistant && message.metadata?.proposal && (
                  <AdminProposalCard proposal={message.metadata.proposal} applied={message.metadata.applied === true} onReview={setProposalToConfirm} />
                )}
              </Message>
            );
          })}
          {(status === "submitted" || status === "streaming") && (
            <div className="flex items-center gap-2 px-2 text-sm text-muted-foreground" aria-live="polite">
              <Bot className="h-4 w-4 text-primary" />
              <Shimmer>{status === "submitted" ? "Reviewing admin records…" : "Preparing a recommendation…"}</Shimmer>
            </div>
          )}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>

      <div className="mt-4 border-t border-border pt-4">
        <PromptInput onSubmit={sendMessage}>
          <PromptInputTextarea id="admin-ai-composer" autoFocus placeholder="Ask about a category review or commission setting…" />
          <PromptInputFooter className="justify-end">
            <PromptInputSubmit status={status} onStop={stop} />
          </PromptInputFooter>
        </PromptInput>
      </div>

      <AlertDialog open={proposalToConfirm !== null} onOpenChange={(open) => { if (!open && !applying) setProposalToConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Apply this recommendation?</AlertDialogTitle>
            <AlertDialogDescription>
              {proposalToConfirm?.summary}
              {proposalToConfirm?.kind === "catalog" && " Matching listings will be mapped to the approved service catalog."}
              {proposalToConfirm?.kind === "commission" && " The platform commission settings will change immediately."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={applying}>Cancel</AlertDialogCancel>
            <Button type="button" onClick={applyProposal} disabled={applying} className="gap-2">
              <Check className="h-4 w-4" />{applying ? "Applying…" : "Confirm & apply"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
};

export default AdminAIAssistantTab;