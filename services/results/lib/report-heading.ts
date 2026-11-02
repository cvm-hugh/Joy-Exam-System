// Earlier paper templates explicitly put each word of these default English
// headings on its own line. Normalize them at rendering time so existing papers
// get natural word wrapping without changing their saved text or font settings.
const DEFAULT_HEADINGS = new Set(['Your Ability Analysis', 'Your Learning Suggestions']);

export function reportHeadingText(value: string): string {
  const words = value.trim().replace(/\s+/gu, ' ');
  return DEFAULT_HEADINGS.has(words) ? words : value;
}
