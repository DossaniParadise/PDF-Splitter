# PDF Splitter

https://dossaniparadise.github.io/PDF-Splitter/

Drop in one or more PDFs. Every page becomes its own PDF, and you download them all as one ZIP.

- Files are named by page number: `01.pdf`, `02.pdf`, … (numbered across everything you dropped in).
- Type a name next to any page to use that instead, e.g. `Harold Beaver.pdf`. Same name twice becomes `Harold Beaver (2).pdf`.
- Everything runs in the browser. Files are never uploaded or saved anywhere.

## Files

```
index.html   page
styles.css   styles (light and dark)
app.js       drag and drop, page thumbnails, splitting, zipping
vendor/      pdf.js 6.5, pdf-lib 1.17, JSZip 3.10 (bundled, no build step)
```

Hosted on GitHub Pages from the `main` branch root. Any push to `main` updates the site.
