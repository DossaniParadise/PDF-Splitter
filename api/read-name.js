// Reads the person's name from one scanned page image.
// Stateless: the image is held in memory for this request only and never written anywhere.
import { generateText } from 'ai';

const MODEL = process.env.NAME_MODEL || 'anthropic/claude-sonnet-5.5';
const MAX_BYTES = 4 * 1024 * 1024;

const PROMPT = `This image is one scanned page of a form filled out by one person.
Find the person's name, the one written on the "PRINT YOUR NAME" / "Name" line near the top.
It is usually handwritten. Use the signature, address and other handwriting on the page only to help
decide unclear letters. Do not guess a name that is not on the page.

Reply with only JSON, no other text:
{"name": "First Last", "confidence": "high" | "medium" | "low"}

- Write the name in Title Case, the way the person wrote it (include a middle initial if written).
- If only a first name is written, return just that.
- If there is no readable name, return {"name": "", "confidence": "low"}.`;

export async function POST(request) {
  try {
    const { image } = await request.json();
    if (typeof image !== 'string' || !image.startsWith('data:image/')) {
      return json({ error: 'Expected a data:image/... URL in "image".' }, 400);
    }
    const [header, base64] = image.split(',', 2);
    const mediaType = header.slice(5, header.indexOf(';'));
    if (base64.length * 0.75 > MAX_BYTES) return json({ error: 'Image too large.' }, 413);

    const { text } = await generateText({
      model: MODEL,
      temperature: 0,
      maxOutputTokens: 100,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'file', data: base64, mediaType },
            { type: 'text', text: PROMPT },
          ],
        },
      ],
    });

    const match = text.match(/\{[\s\S]*\}/);
    let parsed = { name: '', confidence: 'low' };
    if (match) {
      try { parsed = JSON.parse(match[0]); } catch { /* fall through to empty */ }
    }
    const name = String(parsed.name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const confidence = ['high', 'medium', 'low'].includes(parsed.confidence) ? parsed.confidence : 'low';
    return json({ name, confidence: name ? confidence : 'low' });
  } catch (err) {
    console.error('read-name failed:', err?.message || err);
    return json({ error: 'Could not read this page.' }, 502);
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
