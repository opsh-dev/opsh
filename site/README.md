# opsh.dev

The website and documentation for [opsh](https://github.com/xetxezarreta/opsh).

## Stack

- **Astro** with **Starlight** for the docs.
- A custom Astro landing page at `/`.
- Dark-first styling with a readable warm charcoal palette; docs still support light and auto.
- Pagefind for local search.
- Cloudflare Pages for hosting.
- `public/install` is the one-shot installer served at `https://opsh.dev/install`.

## Development

From the repository root:

```bash
npm install
npm run site:dev
```

Or from this directory:

```bash
npm run dev
```

The docs are generated from the Markdown files in [`../docs`](../docs) and
[`../SECURITY.md`](../SECURITY.md). Do not edit the generated files under
`src/content/docs/docs/`; run:

```bash
npm run site:sync
```

The sync script also copies the branding assets from `../docs/assets` into
`public/assets` and `src/assets`.

## Build and preview

```bash
npm run site:build
npm run site:preview
npm run site:check
npm run site:assets
```

`site:assets` renders the terminal mock and social preview from their SVG sources in
`../docs/assets/`.

The static output is written to `site/dist`.

## Deployment

Cloudflare Pages:

- Root directory: `site`
- Build command: `npm install && npm run build`
- Output directory: `dist`
- Node version: `22.23.4` or newer in the 22.x line
- Custom domain: `opsh.dev`
- `www.opsh.dev` should redirect to the apex.

`public/_headers` sets the installer content type and long-lived cache headers for
assets. `public/_redirects` makes `/install.sh` redirect to `/install`.

## Installer

`public/install` installs the published npm package into a per-user prefix and
writes an `install.json` file for a future `opsh upgrade` implementation. It
defaults to `@xetxezarreta/opsh`; keep this in sync with the package name if it
changes.

## A note on the Astro version

The site is pinned to Astro 6.4.8 because the Astro 7 native compiler requires
CPU instructions that are unavailable in this project's QEMU-based development
VM. The site is fully static and does not use Astro SSR, server endpoints, or
untrusted MDX input. Move to Astro 7 in CI and on normal hardware when possible,
then run `npm audit` and rebuild the docs.
