# ChessProbe website (#891)

The public landing page, published at the root of the GitHub Pages site. It is plain HTML and CSS with no JavaScript
and only relative links, so it works under any base path.

| Path | What it is |
|---|---|
| `index.html` | The page |
| `assets/site/site.css` | Styles. The colours, fonts and shapes are the application's own (`frontend/src/app/globals.css`, `frontend/src/components/Header.tsx`); change them there first |
| `assets/site/fonts/` | The Latin subsets of Plus Jakarta Sans and JetBrains Mono, taken from the interface build |
| `assets/site/img/` | Screenshots of the real interface in demo mode, on made-up sample games |
| `assets/site/favicon.svg` | The header mark |

`scripts/build-docs-site.mjs` copies `index.html` and `assets/` into the staged site before Jekyll runs and generates
`docs/index.md` (the documentation home). The root `README.md` is published at `/README.html` (its own permalink), and the other folders' READMEs
still become their folder's index, as before (`docs/generated/`). `.github/workflows/docs.yml` builds and publishes it, and loads the result.

## Refreshing the screenshots

When the interface changes visibly:

```sh
(cd frontend && NEXT_PUBLIC_DEMO_MODE=true npm run build)
node scripts/capture-website-screenshots.mjs
```

The script crops off the demo's own notice bar. If a screenshot's height changes, update its `width` and `height` in
`index.html`.

## Things to keep true

The page says only what exists. Update it when these change:

- **Downloads.** No installer has been published, so the "Get ChessProbe" section says so and has no download links.
  `scripts/website.test.mjs` fails if an installer link is added without that being a deliberate change.
- **Platforms.** macOS (Apple silicon) is the only build that has been run; Windows and Linux are unbuilt (#894).
- **License.** The footer says ChessProbe's original material is MIT-licensed and that third-party components keep their own licences (`LICENSE` at the repository root). Keep it in step with `LICENSE`. The footer links to `https://github.com/NathanZK/ChessProbe/blob/main/LICENSE`, which answers 404 until `LICENSE` is on `main`, so the licence change must be merged before (or in the same merge as) the site that carries this footer is deployed; it cannot be made to resolve earlier. A fork's page still points at the upstream file.
- **Demo.** It answers from recorded sample data. The page says so; do not describe it as the full application.
- **Chess.com.** The footer says the project is not affiliated with Chess.com (`licenses/lib/statements.mjs` holds the sentence; a test keeps it the same on the README, the footer and the notices page).
- **Notices.** The footer links to `third-party-notices/`, a page `docs.yml` generates from `licenses/policy.json` and the demo build, and credits the Cburnett chess pieces. A new font, image or icon on the page is listed in `licenses/policy.json` by hand.

## Checks

`node --test scripts/website.test.mjs` runs without a browser: no scripts, one `h1`, alt text and sizes on images,
every local link and font present, nothing loaded from other hosts. `scripts/verify-site.mjs` loads the built and the
deployed site.
