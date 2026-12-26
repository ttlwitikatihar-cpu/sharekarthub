import { useEffect, useRef, useState } from "react";
import type { ChatStatus } from "ai";
import { Link } from "react-router-dom";
import { ArrowUpRight, Bot, CircleHelp, PackageSearch, Trash2, UserRound } from "lucide-react";
import { z } from "zod";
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
import { Button } from "@/components/ui/button";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import {
  createTextMessage,
  extractStreamingJsonString,
  getMessageText,
  helperHistoryKey,
  readAssistantEventStream,
  readHelperMessages,
  saveHelperMessages,
  type HelperMessage,
  type PublicListingResult,
} from "@/lib/assistant-chat";
import { useToast } from "@/hooks/use-toast";

const StreamListingsSchema = z.object({
  listings: z.array(z.object({
    id: z.string().uuid(),
    title: z.string(),
    description: z.string(),
    price: z.number().nullable(),
    category: z.string(),
    listing_type: z.string(),
    location: z.string(),
    status: z.string(),
    image_url: z.string().url().nullable(),
  }).strict()).max(12),
}).strict();

const DeltaSchema = z.object({ delta: z.string() }).strict();
const DoneSchema = z.object({
  answer: z.string().min(1),
  listing_ids: z.array(z.string().uuid()).max(8),
}).strict();
const ErrorSchema = z.object({ message: z.string() }).strict();

const ListingResult = ({ listing }: { listing: PublicListingResult }) => {
  const price = listing.category === "donate" || listing.price === 0
    ? "Free"
    : listing.price === null
      ? "Ask for price"
      : new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(listing.price);

  return (
    <article className="overflow-hidden rounded-md border border-border bg-card">
      {listing.image_url && (
        <img src={listing.image_url} alt={listing.title} loading="lazy" className="h-36 w-full object-cover" />
      )}
      <div className="space-y-2 p-3">
        <div className="flex items-start justify-between gap-2">
          <h3 className="line-clamp-2 text-sm font-semibold">{listing.title}</h3>
          {listing.status === "out_of_stock" && <span className="shrink-0 rounded-sm bg-muted px-2 py-1 text-[11px] text-muted-foreground">Out of stock</span>}
        </div>
        <p className="text-sm font-semibold text-primary">{price}</p>
        {listing.location && <p className="truncate text-xs text-muted-foreground">{listing.location}</p>}
        <Button asChild size="sm" variant="outline" className="w-full gap-2">
          <Link to={`/item/${listing.id}`}>View listing <ArrowUpRight className="h-3.5 w-3.5" /></Link>
        </Button>
      </div>
    </article>
  );
};

const MarketplaceHelper = () => {
  const { user, loading } = useAuth();
  const { toast } = useToast();
  const historyKey = helperHistoryKey(user?.id ?? "signed-out");
  const [messages, setMessages] = useState<HelperMessage[]>([]);
  const [status, setStatus] = useState<ChatStatus>("ready");
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  useEffect(() => {
    setMessages(user ? readHelperMessages(historyKey) : []);
  }, [historyKey, user]);

  const clearHistory = () => {
    setMessages([]);
    saveHelperMessages([], historyKey);
  };

  const sendMessage = async ({ text }: { text: string }) => {
    const content = text.trim();
    if (!content || !user || status === "submitted" || status === "streaming") return;

    const userMessage = createTextMessage("user", content);
    const submitted = [...messages, userMessage].slice(-36);
    setMessages(submitted);
    saveHelperMessages(submitted, historyKey);

    const assistantId = crypto.randomUUID();
    const placeholder: HelperMessage = {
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
    let listings: PublicListingResult[] = [];
    const finalResult: { value: { answer: string; listing_ids: string[] } | null } = { value: null };
    let streamError: string | null = null;

    const updateDraft = (value: string) => {
      setMessages((current) => current.map((message) => message.id === assistantId
        ? { ...message, parts: [{ type: "text", text: value, state: "streaming" }] }
        : message));
    };

    try {
      const { data, error } = await supabase.functions.invoke<unknown>("shopper-assistant", {
        body: {
          messages: submitted.slice(-16).map((message) => ({ role: message.role, content: getMessageText(message) })),
        },
        signal: controller.signal,
      });
      if (error) throw new Error("The assistant could not start. Please try again.");
      const response = data instanceof Response
        ? data
        : data && typeof data === "object" && "body" in data && data.body instanceof ReadableStream
          ? new Response(data.body)
          : null;
      if (!response?.ok) throw new Error("The assistant response was unavailable. Please try again.");

      await readAssistantEventStream(response, (name, payload) => {
        if (name === "listings") {
          const parsed = StreamListingsSchema.safeParse(payload);
          if (parsed.success) listings = parsed.data.listings.map((listing) => ({
            id: listing.id ?? "",
            title: listing.title ?? "",
            description: listing.description ?? "",
            price: listing.price ?? null,
            category: listing.category ?? "",
            listing_type: listing.listing_type ?? "",
            location: listing.location ?? "",
            status: listing.status ?? "",
            image_url: listing.image_url ?? null,
          }));
        } else if (name === "delta") {
          const parsed = DeltaSchema.safeParse(payload);
          if (!parsed.success) return;
          setStatus("streaming");
          outputBuffer += parsed.data.delta;
          partialAnswer = extractStreamingJsonString(outputBuffer, "answer") ?? partialAnswer;
          if (partialAnswer) updateDraft(partialAnswer);
        } else if (name === "done") {
          const parsed = DoneSchema.safeParse(payload);
          if (parsed.success && typeof parsed.data.answer === "string") {
            finalResult.value = {
              answer: parsed.data.answer,
              listing_ids: parsed.data.listing_ids ?? [],
            };
          }
        } else if (name === "error") {
          const parsed = ErrorSchema.safeParse(payload);
          streamError = parsed.success ? parsed.data.message : "The assistant could not finish this response.";
        }
      });

      if (streamError) throw new Error(streamError);
      if (!finalResult.value) throw new Error("The assistant could not validate its response. Please ask again.");
      const reply = finalResult.value;
      const selectedListings = listings.filter((listing) => reply.listing_ids.includes(listing.id));
      const completed = createTextMessage("assistant", reply.answer, { listings: selectedListings });
      const next = [...submitted, completed].slice(-36);
      setMessages(next);
      saveHelperMessages(next, historyKey);
      setStatus("ready");
      document.getElementById("shopper-helper-composer")?.focus();
    } catch (error) {
      const stopped = controller.signal.aborted;
      const message = stopped
        ? `${partialAnswer ? `${partialAnswer}\n\n` : ""}Response stopped. You can continue with another question.`
        : `${partialAnswer ? `${partialAnswer}\n\n` : ""}${error instanceof Error ? error.message : "The assistant could not finish this response."}`;
      const completed = createTextMessage("assistant", message);
      const next = [...submitted, completed].slice(-36);
      setMessages(next);
      saveHelperMessages(next, historyKey);
      setStatus(stopped ? "ready" : "error");
      if (!stopped) toast({ title: "Assistant unavailable", description: message, variant: "destructive" });
    } finally {
      controllerRef.current = null;
      document.getElementById("shopper-helper-composer")?.focus();
    }
  };

  const stop = () => controllerRef.current?.abort();

  return (
    <div className="min-h-screen bg-background text-foreground">
      <Navbar />
      <main className="container flex min-h-[calc(100dvh-4rem)] max-w-5xl flex-col py-5 sm:py-7">
        <header className="mb-4 flex items-center justify-between gap-3 border-b border-border pb-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"><PackageSearch className="h-5 w-5" /></div>
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase text-muted-foreground">ShareKart Guide</p>
              <h1 className="truncate text-xl font-bold">Ask about the marketplace</h1>
            </div>
          </div>
          {messages.length > 0 && (
            <Button type="button" variant="ghost" size="icon" aria-label="Clear conversation" onClick={clearHistory}>
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </header>

        {loading ? (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">Checking your sign-in…</div>
        ) : !user ? (
          <section className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
            <CircleHelp className="h-10 w-10 text-primary" />
            <h2 className="text-xl font-semibold">Sign in to ask ShareKart Guide</h2>
            <p className="max-w-md text-sm text-muted-foreground">Your questions and saved conversation stay connected to your account on this device.</p>
            <Button asChild><Link to="/auth">Sign in</Link></Button>
          </section>
        ) : (
          <>
            <Conversation className="min-h-[24rem] flex-1 border-x-0 bg-transparent">
              <ConversationContent className="mx-auto w-full max-w-4xl gap-6 px-1 py-5 sm:px-4">
                {messages.length === 0 ? (
                  <ConversationEmptyState title="What can I help you find?" description="Ask about renting, buying, donating, services, or how ShareKart works." icon={<PackageSearch className="h-8 w-8 text-primary" />} />
                ) : messages.map((message) => {
                  const assistant = message.role === "assistant";
                  const text = getMessageText(message);
                  return (
                    <Message key={message.id} from={message.role} className="max-w-full">
                      <div className={`flex items-center gap-2 text-xs font-medium ${assistant ? "text-primary" : "text-muted-foreground"}`}>
                        {assistant ? <PackageSearch className="h-4 w-4" /> : <UserRound className="h-4 w-4" />}
                        {assistant ? "ShareKart Guide" : "You"}
                      </div>
                      {text && <MessageContent className={assistant ? "" : "group-[.is-user]:bg-primary group-[.is-user]:text-primary-foreground"}><MessageResponse>{text}</MessageResponse></MessageContent>}
                      {assistant && (message.metadata?.listings.length ?? 0) > 0 && (
                        <div className="mt-2 grid w-full gap-3 sm:grid-cols-2 lg:grid-cols-3">
                          {message.metadata?.listings.map((listing) => <ListingResult key={listing.id} listing={listing} />)}
                        </div>
                      )}
                    </Message>
                  );
                })}
                {(status === "submitted" || status === "streaming") && (
                  <div className="flex items-center gap-2 px-2 text-sm text-muted-foreground" aria-live="polite">
                    <Bot className="h-4 w-4 text-primary" />
                    <Shimmer>{status === "submitted" ? "Searching listings…" : "Writing a reply…"}</Shimmer>
                  </div>
                )}
              </ConversationContent>
              <ConversationScrollButton />
            </Conversation>
            <div className="mt-4 border-t border-border pt-4">
              <PromptInput onSubmit={sendMessage}>
                <PromptInputTextarea id="shopper-helper-composer" autoFocus placeholder="Ask about a listing, service, rental, or donation…" />
                <PromptInputFooter className="justify-end">
                  <PromptInputSubmit status={status} disabled={!user} onStop={stop} />
                </PromptInputFooter>
              </PromptInput>
              <p className="mt-2 text-center text-xs text-muted-foreground">Listing suggestions use public item details only. Seller contact is handled through the marketplace.</p>
            </div>
          </>
        )}
      </main>
      <Footer />
    </div>
  );
};

export default MarketplaceHelper;