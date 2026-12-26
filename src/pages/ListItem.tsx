import { useState, useRef, useEffect } from "react";
import { useNavigate, Link } from "react-router-dom";
import { motion } from "framer-motion";
import { ArrowLeft, X, ImagePlus, Navigation, Store, Camera, ScanLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { useGeolocation } from "@/hooks/use-geolocation";
import { useQuery } from "@tanstack/react-query";
import SEO from "@/components/SEO";
import { useServiceCatalog } from "@/hooks/use-service-catalog";
import { ListingSuggestionSchema, photoForAnalysis, suggestionDescription } from "@/lib/smart-listing";
import { readAssistantEventStream } from "@/lib/assistant-chat";

const ListItem = () => {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user } = useAuth();
  const [loading, setLoading] = useState(false);
  const [category, setCategory] = useState("");
  const [listingType, setListingType] = useState("product");
  const [serviceCategory, setServiceCategory] = useState("");
  const [serviceSubcategory, setServiceSubcategory] = useState("");
  const [customServiceCategory, setCustomServiceCategory] = useState("");
  const [customServiceName, setCustomServiceName] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [price, setPrice] = useState("");
  const [deposit, setDeposit] = useState("");
  const [location, setLocation] = useState("");
  const [condition, setCondition] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [imageFiles, setImageFiles] = useState<File[]>([]);
  const [imagePreviews, setImagePreviews] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisMessage, setAnalysisMessage] = useState("");
  const [autoAnalyze, setAutoAnalyze] = useState(true);
  const [tags, setTags] = useState("");
  const [uncertainties, setUncertainties] = useState<string[]>([]);
  const analysisBusy = useRef(false);
  const photoVersion = useRef(0);
  const { position, loading: geoLoading, requestLocation } = useGeolocation();
  const { categories: SERVICE_CATEGORIES, getParent: getServiceParent } = useServiceCatalog();
  const selectedServiceCategory = SERVICE_CATEGORIES.find((service) => service.slug === serviceCategory);
  const serviceOptions = selectedServiceCategory?.services ?? [];
  const otherServiceOption = serviceOptions.find((service) => service.label === "Other");
  const showCustomServiceName = serviceCategory === "custom-category" || serviceSubcategory === otherServiceOption?.slug;
  const canPublish = listingType === "product"
    ? Boolean(category)
    : Boolean(serviceCategory && (serviceCategory === "custom-category"
      ? customServiceCategory.trim() && customServiceName.trim()
      : serviceSubcategory && (!showCustomServiceName || customServiceName.trim())));

  useEffect(() => () => { imagePreviews.forEach(url => URL.revokeObjectURL(url)); }, [imagePreviews]);

  const analyzePhotos = async (files: File[], version = photoVersion.current) => {
    if (analysisBusy.current || files.length === 0) return;
    analysisBusy.current = true;
    setAnalyzing(true);
    setAnalysisMessage("Analyzing your photos…");
    const before = { title, description, condition, serviceCategory, serviceSubcategory, tags };
    try {
      const images = await Promise.all(files.map(photoForAnalysis));
      const { data, error } = await supabase.functions.invoke<unknown>("smart-listing", { body: {
        images, listingType,
        services: SERVICE_CATEGORIES.flatMap(category => category.services.filter(service => service.label !== "Other").map(service => ({ category: category.slug, service: service.slug, label: `${category.label}: ${service.label}` }))).slice(0, 300),
      } });
      if (error || !(data instanceof Response)) throw new Error("Photo suggestions are unavailable. You can still fill the form yourself.");
      let finished = false;
      let failure = "";
      await readAssistantEventStream(data, (event, payload) => {
        if (event === "delta") setAnalysisMessage("Creating a title, description and category suggestions…");
        if (event === "error") {
          failure = payload && typeof payload === "object" && "message" in payload && typeof payload.message === "string" ? payload.message : "Unable to analyze these photos.";
        }
        if (event !== "done") return;
        const parsed = ListingSuggestionSchema.safeParse(payload);
        if (!parsed.success) return;
        finished = true;
        if (version !== photoVersion.current) return;
        const suggestion = parsed.data;
        setTitle(current => current === before.title && !current ? suggestion.title : current);
        setDescription(current => current === before.description && !current ? suggestionDescription(suggestion) : current);
        setCondition(current => current === before.condition && !current ? suggestion.condition : current);
        setTags(current => current === before.tags && !current ? suggestion.tags.join(", ") : current);
        if (listingType === "service" && !before.serviceCategory && !before.serviceSubcategory) {
          setServiceCategory(current => current || suggestion.service_category || "");
          setServiceSubcategory(current => current || suggestion.service_subcategory || "");
        }
        setUncertainties(suggestion.uncertainties);
        setAnalysisMessage("Suggestions added to empty fields. Review and edit everything before publishing.");
      });
      if (failure) throw new Error(failure);
      if (!finished) throw new Error("The photo analysis did not finish. Your photos and form are unchanged.");
    } catch (error) {
      setAnalysisMessage(error instanceof Error ? error.message : "Photo suggestions could not be generated.");
    } finally { analysisBusy.current = false; setAnalyzing(false); }
  };

  const { data: profile } = useQuery({
    queryKey: ["my-profile-listitem", user?.id],
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("shop_name").eq("user_id", user!.id).single();
      return data;
    },
    enabled: !!user,
  });

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.some(file => !["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024)) {
      toast({ title: "Use JPEG, PNG or WebP photos under 10 MB", variant: "destructive" });
      return;
    }
    if (imageFiles.length + files.length > 5) {
      toast({ title: "Max 5 images", variant: "destructive" });
      return;
    }
    const newFiles = [...imageFiles, ...files];
    setImageFiles(newFiles);
    setImagePreviews(newFiles.map((f) => URL.createObjectURL(f)));
    photoVersion.current += 1;
    if (autoAnalyze) void analyzePhotos(newFiles, photoVersion.current);
  };

  const removeImage = (index: number) => {
    photoVersion.current += 1;
    const newFiles = imageFiles.filter((_, i) => i !== index);
    setImageFiles(newFiles);
    setImagePreviews(newFiles.map((f) => URL.createObjectURL(f)));
  };

  const uploadImages = async (): Promise<string[]> => {
    const urls: string[] = [];
    for (const file of imageFiles) {
      const ext = file.name.split(".").pop();
      const path = `${user!.id}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
      const { error } = await supabase.storage.from("listing-images").upload(path, file);
      if (error) throw error;
      const { data } = supabase.storage.from("listing-images").getPublicUrl(path);
      urls.push(data.publicUrl);
    }
    return urls;
  };

  if (!user) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center space-y-4">
            <p className="text-muted-foreground">You need to sign in to list an item.</p>
            <Link to="/auth"><Button>Sign In</Button></Link>
          </div>
        </div>
        <Footer />
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);

    try {
      const images = imageFiles.length > 0 ? await uploadImages() : [];

      const { error } = await supabase.from("listings").insert({
        user_id: user.id,
        title,
        description: tags.trim() ? `${description}\n\nKeywords: ${tags.trim()}` : description,
        category: listingType === "service" ? "sell" : category,
        listing_type: listingType,
        service_category: listingType === "service" ? (serviceCategory === "custom-category" ? "other-services" : serviceCategory || null) : null,
        service_subcategory: listingType === "service"
          ? serviceCategory === "custom-category"
            ? `custom:${customServiceCategory.trim()} — ${customServiceName.trim()}`
            : showCustomServiceName
              ? `custom:${customServiceName.trim()}`
              : serviceSubcategory || null
          : null,
        price: listingType === "product" && category === "donate" ? 0 : Number(price),
        security_deposit: listingType === "product" && category === "rent" ? Number(deposit) : 0,
        location,
        condition: listingType === "product" ? condition || "good" : null,
        quantity: listingType === "product" ? Number(quantity) || 1 : 1,
        images,
        latitude: position?.latitude ?? null,
        longitude: position?.longitude ?? null,
      } as any);

      if (error) throw error;
      toast({ title: "Item listed!", description: "Your item has been published." });
      navigate("/");
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <SEO
        title="List an Item — ShareKart"
        description="Publish a product or service on ShareKart to rent, sell, or donate to your local community."
        path="/list-item"
      />
      <Navbar />
      <main className="container flex-1 py-8 max-w-2xl">
        <Link to="/" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-primary mb-6 transition-colors">
          <ArrowLeft className="h-4 w-4" /> Back
        </Link>

        <motion.div initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }}>
          <h1 className="text-2xl font-bold mb-1">List an Item</h1>
          <p className="text-sm text-muted-foreground mb-6">Share something with the community — rent it, sell it, or give it away.</p>

          {profile?.shop_name && (
            <div className="flex items-center gap-2 text-sm bg-primary/5 border border-primary/20 rounded-lg px-3 py-2 mb-4">
              <Store className="h-4 w-4 text-primary" />
              <span>Listing as <strong>{profile.shop_name}</strong></span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="space-y-2">
              <Label>Title</Label>
              <Input placeholder="e.g. Canon EOS R5 Camera" value={title} onChange={(e) => setTitle(e.target.value)} required />
            </div>

            <div className="grid grid-cols-2 gap-4">
              {listingType === "product" && <div className="space-y-2">
                <Label>Listing category</Label>
                <Select value={category} onValueChange={setCategory} required>
                  <SelectTrigger><SelectValue placeholder="Select category" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="sell">Sell</SelectItem>
                    <SelectItem value="rent">Rent</SelectItem>
                    <SelectItem value="donate">Donate</SelectItem>
                  </SelectContent>
                </Select>
              </div>}
              <div className="space-y-2">
                <Label>Type</Label>
                <Select value={listingType} onValueChange={setListingType}>
                  <SelectTrigger><SelectValue placeholder="Product or Service" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="product">Product</SelectItem>
                    <SelectItem value="service">Service</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {listingType === "service" && (
              <div className="space-y-3 rounded-lg border border-primary/20 bg-primary/5 p-3">
                <div className="space-y-2">
                  <Label>Service category</Label>
                  <Select value={serviceCategory} onValueChange={(value) => { setServiceCategory(value); setServiceSubcategory(""); setCustomServiceCategory(""); setCustomServiceName(""); }} required>
                    <SelectTrigger><SelectValue placeholder="Choose a service category" /></SelectTrigger>
                    <SelectContent>
                      {SERVICE_CATEGORIES.map((service) => <SelectItem key={service.slug} value={service.slug}>{service.label}</SelectItem>)}
                      <SelectItem value="custom-category">Other category</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {serviceCategory === "custom-category" ? (
                  <>
                    <div className="space-y-2"><Label htmlFor="custom-service-category">Your service category</Label><Input id="custom-service-category" value={customServiceCategory} onChange={(e) => setCustomServiceCategory(e.target.value)} placeholder="e.g. Pet care" required /></div>
                    <div className="space-y-2"><Label htmlFor="custom-service-name">Service offered</Label><Input id="custom-service-name" value={customServiceName} onChange={(e) => setCustomServiceName(e.target.value)} placeholder="e.g. Dog walking" required /></div>
                  </>
                ) : (
                  <>
                    <div className="space-y-2">
                      <Label>Service needed</Label>
                      <Select value={serviceSubcategory} onValueChange={(value) => { setServiceSubcategory(value); setCustomServiceName(""); }} required disabled={!serviceCategory}>
                        <SelectTrigger><SelectValue placeholder="Choose the exact service" /></SelectTrigger>
                        <SelectContent>{serviceOptions.map((service) => <SelectItem key={service.slug} value={service.slug}>{service.label}</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                    {showCustomServiceName && <div className="space-y-2"><Label htmlFor="custom-service-name">Describe the service</Label><Input id="custom-service-name" value={customServiceName} onChange={(e) => setCustomServiceName(e.target.value)} placeholder="Enter the service you offer" required /></div>}
                  </>
                )}
                <p className="text-xs text-muted-foreground">Choose a matching service or add your own under Other.</p>
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>{listingType === "service" ? "Service fee" : "Price"} {listingType === "product" && category === "donate" && "(N/A)"}</Label>
                <Input type="number" placeholder="₹0" disabled={listingType === "product" && category === "donate"} value={price} onChange={(e) => setPrice(e.target.value)} />
              </div>
              {listingType === "product" && category === "rent" && <div className="space-y-2">
                <Label>Security Deposit</Label>
                <Input type="number" placeholder="₹0" value={deposit} onChange={(e) => setDeposit(e.target.value)} />
              </div>}
            </div>

            <div className="space-y-2">
              <Label>Location</Label>
              <div className="flex gap-2">
                <Input placeholder="e.g. Mumbai, MH" value={location} onChange={(e) => setLocation(e.target.value)} required className="flex-1" />
                <Button type="button" variant="outline" size="icon" onClick={requestLocation} disabled={geoLoading} aria-label="Use my live location">
                  <Navigation className={`h-4 w-4 ${position ? "text-primary" : "text-muted-foreground"}`} />
                </Button>
              </div>
              {position && (
                <p className="text-xs text-muted-foreground">📍 GPS coordinates captured ({position.latitude.toFixed(4)}, {position.longitude.toFixed(4)})</p>
              )}
            </div>

            {listingType === "product" && <div className="space-y-2">
              <Label>Condition</Label>
              <Select value={condition} onValueChange={setCondition}>
                <SelectTrigger><SelectValue placeholder="Select condition" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="new">New</SelectItem>
                  <SelectItem value="like-new">Like New</SelectItem>
                  <SelectItem value="excellent">Excellent</SelectItem>
                  <SelectItem value="good">Good</SelectItem>
                  <SelectItem value="fair">Fair</SelectItem>
                </SelectContent>
              </Select>
            </div>}

            {listingType === "product" && <div className="space-y-2">
              <Label>Quantity</Label>
              <Input type="number" min="1" placeholder="1" value={quantity} onChange={(e) => setQuantity(e.target.value)} required />
            </div>}

            <div className="space-y-2">
              <Label>Description</Label>
              <Textarea placeholder="Describe your item..." rows={4} value={description} onChange={(e) => setDescription(e.target.value)} required />
            </div>

            <div className="space-y-2">
              <Label>Photos (up to 5)</Label>
              <input ref={cameraInputRef} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="hidden" onChange={handleImageSelect} onClick={e => { e.currentTarget.value = ""; }} />
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={handleImageSelect}
                onClick={(e) => { (e.target as HTMLInputElement).value = ''; }}
              />
              {imagePreviews.length > 0 && (
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 mb-2">
                  {imagePreviews.map((src, i) => (
                    <div key={i} className="relative aspect-square rounded-lg overflow-hidden border border-border">
                      <img src={src} alt="" className="h-full w-full object-cover" />
                      <button type="button" onClick={() => removeImage(i)} className="absolute top-1 right-1 bg-background/80 rounded-full p-0.5" aria-label="Remove image">
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {imageFiles.length < 5 && <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => cameraInputRef.current?.click()}><Camera className="h-4 w-4" />Take photo</Button>
                <Button type="button" variant="outline" onClick={() => fileInputRef.current?.click()}><ImagePlus className="h-4 w-4" />Choose photos</Button>
              </div>}
              <div className="rounded-lg border border-primary/20 bg-primary/5 p-4 space-y-3">
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={autoAnalyze} onChange={e => setAutoAnalyze(e.target.checked)} />Suggest listing details from photos</label>
                <p className="text-xs text-muted-foreground">Photos are sent to the AI service for analysis. Nothing is published until you confirm.</p>
                <Button type="button" size="sm" variant="outline" disabled={analyzing || !imageFiles.length} onClick={() => void analyzePhotos(imageFiles)}><ScanLine className={`h-4 w-4 ${analyzing ? "animate-pulse" : ""}`} />{analyzing ? "Analyzing photos…" : "Analyze photos"}</Button>
                {analysisMessage && <p role="status" className="text-sm text-primary">{analysisMessage}</p>}
                {uncertainties.length > 0 && <div className="text-xs text-muted-foreground"><p className="font-semibold">Please confirm:</p><ul className="list-disc pl-4">{uncertainties.map(note => <li key={note}>{note}</li>)}</ul></div>}
              </div>
            </div>
            <div className="space-y-2"><Label htmlFor="listing-keywords">Keywords (optional)</Label><Input id="listing-keywords" value={tags} onChange={e => setTags(e.target.value)} placeholder="Bicycle, cycling, outdoor" /><p className="text-xs text-muted-foreground">Edit or remove any suggestions. Keywords are saved with the description.</p></div>

            <Button type="submit" size="lg" className="w-full" disabled={loading || analyzing || !canPublish}>
              {loading ? "Publishing..." : "Publish Listing"}
            </Button>
          </form>
        </motion.div>
      </main>
      <Footer />
    </div>
  );
};

export default ListItem;
