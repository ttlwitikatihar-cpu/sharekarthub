import { z } from "zod";
export const ListingSuggestionSchema = z.object({
  title: z.string().max(180), description: z.string().max(5000),
  condition: z.enum(["", "new", "like-new", "good", "fair"]), item_category: z.string(), brand: z.string(),
  service_category: z.string().nullable(), service_subcategory: z.string().nullable(),
  features: z.array(z.string()), tags: z.array(z.string()), uncertainties: z.array(z.string()),
}).strict();
export type ListingSuggestion = z.infer<typeof ListingSuggestionSchema>;
export function suggestionDescription(suggestion: ListingSuggestion): string {
  return [suggestion.description, suggestion.item_category ? `Item category: ${suggestion.item_category}` : "", suggestion.brand ? `Visible brand/model: ${suggestion.brand}` : "", suggestion.features.length ? `Visible features:\n${suggestion.features.map(feature => `• ${feature}`).join("\n")}` : ""].filter(Boolean).join("\n\n");
}
export async function photoForAnalysis(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Your browser could not prepare this photo.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.8);
  } finally { bitmap.close(); }
}