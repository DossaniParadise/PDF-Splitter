# PDF Splitter

Drop in one or more scanned PDFs (like stacks of signed member applications). Each page becomes its own PDF, named after the person written on it, and everything downloads as one ZIP.

## How it works

1. **Drop PDFs** onto the page (or click to choose). Many files at once is fine.
2. Each page is rendered in the browser and sent to `/api/read-name`, which asks a vision model (through Vercel AI Gateway) to read the handwritten name on the "PRINT YOUR NAME" line.
3. The list fills in as names come back, with a progress bar. Pages are marked **Ready**, **Please check** (fairly sure), or **saved as NN** (unsure / no name / couldn't read). Click a thumbnail to see the page, click a name to fix it.
4. **Download ZIP** builds one PDF per page in the browser (`Harold Beaver.pdf`, `Brian Marshall.pdf`, …) and zips them.
   - Same name twice → `Harold Beaver (2).pdf`
   - Not read confidently → the page's number in the batch, e.g. `07.pdf` (hover the tag to see the model's guess)

## Nothing is stored

- PDFs are read and split entirely in the browser; the original files never leave the computer.
- Only a JPEG of each page is sent to `/api/read-name`. The function holds it in memory for that one request and returns the name. There's no database, no blob storage, and no logging of images.

## Project layout

```
index.html          page
styles.css          design tokens + styles (light and dark)
app.js              drag/drop, page rendering, progress, splitting, zipping
api/read-name.js    Vercel Function: page image -> { name, confidence }
vendor/             pdf.js 6.5, pdf-lib 1.17, JSZip 3.10 (vendored, no CDN or build step)
vercel.json         function timeout + headers
```

## Deploying on Vercel

1. Import this repo as a new Vercel project (Framework preset: **Other**, no build command).
2. Deploy. On Vercel the function authenticates to AI Gateway automatically (OIDC), so no API key is needed.
3. Optional environment variable:
   - `NAME_MODEL` – AI Gateway model ID to use. Default `subquadratic/subq-savant-1.4` (free tier). With AI Gateway credit, `anthropic/claude-sonnet-5.5` reads messy handwriting better (about $0.003 per page); no code change needed.

## Running locally

```
npm install
npx vercel link      # once
npx vercel env pull  # gets an AI Gateway token for local use
npx vercel dev
```

Or set `AI_GATEWAY_API_KEY` yourself before `vercel dev`.

## Tuning

In `app.js`: `CONCURRENCY` (pages read at once, default 4) and `RENDER_LONG_EDGE` (image size sent for reading, default 1600 px).
The reading prompt lives in `api/read-name.js`; adjust it if you use this for a different form.
