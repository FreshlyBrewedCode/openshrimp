# OpenShrimp website

Astro builds the landing page as static files. The drawings, animation and fonts run locally in
the browser. The page needs no hub, device or API credentials.

## Develop

From the repository root, use the [dev shell](../docs/agents/dev-shell.md) for Bun and Node.js 24.

```sh
nix develop
bun install --frozen-lockfile
bun run website
```

Open [the local site](http://127.0.0.1:7976/openshrimp/). To check the production build, stop
the dev server and run these commands in the same shell.

```sh
bun run website:check
bun run website:build
bun run website:preview
```

The preview serves `website/dist/` at the same address. Scroll through the story on desktop
and mobile, try the weekday switch and tap the assembled device to toggle the reply. With
reduced motion enabled the shrimp stays in place in each scene.

## Where to edit

- [index.astro](src/pages/index.astro) contains the story and page metadata.
- [Components](src/components/) contain the artwork and device reveal.
- [landing.css](src/styles/landing.css) defines the layout and animation. Astro bundles the
  Space Grotesk files from [the design lab](../packages/lab/fonts/).
- [story.ts](src/scripts/story.ts) controls scroll thresholds and interaction.
  [device.ts](src/scripts/device.ts) draws the device on a canvas.

## GitHub Pages

The [Astro configuration](astro.config.mjs) targets
`https://freshlybrewedcode.github.io/openshrimp/`. Keep the project path in `base` so scripts,
fonts and styles resolve under the repository name.

Before the first deployment, open [Settings → Pages](https://github.com/FreshlyBrewedCode/openshrimp/settings/pages)
and select **GitHub Actions** under **Build and deployment → Source**.

The [Website workflow](../.github/workflows/website.yml) checks and builds changes to the site,
shared fonts, workspace manifest, lockfile or workflow on pull requests. On pushes to `main`
with those changes it also publishes only `website/dist/`. To redeploy the current version,
choose **Actions → Website → Run workflow** on `main`.
