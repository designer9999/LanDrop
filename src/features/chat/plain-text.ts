/**
 * A message's text as one plain line, for a preview (a reply quote, the
 * composer's banner, the conversation list): code fences and their language
 * and the backticks of inline code are dropped, whitespace runs become one
 * space. Linear in the length of the text, which comes from the peer.
 */
export function plainText(text: string): string {
  return text
    .replace(/```[\w+#.-]*/g, " ")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
