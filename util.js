export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/* Normalize any message content shape down to plain text (for AI context, previews, search) */
export function toText(content) {
  if (!content) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content.map(i => (i.type === "text" ? (i.text || "") : `[${i.type || "файл"}]`)).join("\n").trim();
  return String(content);
}
