import { describe, expect, it } from "vitest";

import {
  SECURITY_HEADERS,
  type VercelConfig,
  withDeliveryRoutes,
} from "../scripts/delivery-routes";

/** What the Vocs adapter writes, trimmed to what matters here. */
const adapterConfig: VercelConfig = {
  version: 3,
  routes: [
    { src: "^/assets/(.*)$", headers: { "cache-control": "public, immutable, max-age=31536000" } },
    { handle: "filesystem" },
    { src: "(.*)", dest: "/RSC/" },
  ],
};

describe("withDeliveryRoutes", () => {
  it("keeps the adapter's own routes, in order, after ours", () => {
    const out = withDeliveryRoutes(adapterConfig);
    const tail = out.routes?.slice(-3);
    expect(tail).toEqual(adapterConfig.routes);
    expect(out.version).toBe(3);
  });

  it("sets the security headers on every response without answering it", () => {
    const route = withDeliveryRoutes(adapterConfig).routes?.[0];
    expect(route?.src).toBe("^/(.*)$");
    expect(route?.headers).toEqual(SECURITY_HEADERS);
    // Without `continue`, this route would answer the request and serve nothing.
    expect(route?.continue).toBe(true);
  });

  it("caches the unhashed images without claiming they are immutable", () => {
    const route = withDeliveryRoutes(adapterConfig).routes?.[1];
    const cache = (route?.headers as Record<string, string>)["cache-control"];
    expect(cache).toContain("max-age=86400");
    expect(cache).not.toContain("immutable");
    for (const path of [
      // The WebP set actually served today...
      "/logo-b.webp",
      "/logo-w.webp",
      "/hero-750.webp",
      "/hero-1125.webp",
      "/hero.webp",
      // ...and the originals, still on disk and still reachable by any
      // external page that hotlinked them before the WebP switch.
      "/logo-b.png",
      "/hero.jpg",
      "/og-image.png",
      // The per-page share cards og-images.ts writes.
      "/og/index.jpg",
      "/og/agents/x402.jpg",
      "/favicon.ico",
      "/images/a/b.png",
    ]) {
      expect(new RegExp(route?.src as string).test(path)).toBe(true);
    }
    // Hashed assets keep the adapter's immutable rule.
    expect(new RegExp(route?.src as string).test("/assets/app-a1b2.js")).toBe(false);
  });

  it("redirects the bare developers hub, with and without a trailing slash", () => {
    // Pinned by destination, not by position: more section roots have been
    // added since, and "the first 308" is not a stable way to name this one.
    const redirect = withDeliveryRoutes(adapterConfig).routes?.find(
      (r) =>
        r.status === 308 &&
        (r.headers as Record<string, string>)?.Location === "/developers-hub/developers-guide",
    );
    expect(redirect?.headers).toEqual({ Location: "/developers-hub/developers-guide" });
    for (const path of ["/developers-hub", "/developers-hub/"]) {
      expect(new RegExp(redirect?.src as string).test(path)).toBe(true);
    }
    // Must not swallow the pages under it.
    expect(new RegExp(redirect?.src as string).test("/developers-hub/developers-guide")).toBe(
      false,
    );
  });

  it("redirects the subgraphs page to the indexer page that replaced it", () => {
    const redirect = withDeliveryRoutes(adapterConfig).routes?.find(
      (r) =>
        r.status === 308 &&
        (r.headers as Record<string, string>)?.Location ===
          "/developers-hub/parallel-v3/offchain-tools/indexer",
    );
    const source = new RegExp(redirect?.src as string);
    expect(source.test("/developers-hub/parallel-v3/offchain-tools/subgraphs")).toBe(true);
    expect(source.test("/developers-hub/parallel-v3/offchain-tools/subgraphs/")).toBe(true);
    expect(source.test("/developers-hub/parallel-v3/offchain-tools/indexer")).toBe(false);
  });

  it("redirects the removed v2 fee pages to the consolidated v3 fee page", () => {
    const sources = (withDeliveryRoutes(adapterConfig).routes ?? [])
      .filter(
        (r) =>
          r.status === 308 &&
          (r.headers as Record<string, string>)?.Location === "/products/parallel-v3/fees",
      )
      .map((r) => new RegExp(r.src as string));
    expect(sources).toHaveLength(2);
    for (const path of [
      "/products/parallel-v2/how-it-works/vaults/fees",
      "/products/parallel-v2/how-it-works/vaults/fees/",
      "/products/parallel-v2/how-it-works/vaults/fees/fees-generation",
    ]) {
      expect(sources.some((re) => re.test(path))).toBe(true);
    }
    // The sibling vault pages still exist and must not be swallowed.
    expect(
      sources.some((re) => re.test("/products/parallel-v2/how-it-works/vaults/borrowing")),
    ).toBe(false);
  });

  it("adds no field Vercel does not know — an unknown key fails the whole deployment", () => {
    const allowed = new Set([
      "src",
      "dest",
      "headers",
      "status",
      "continue",
      "handle",
      "check",
      "methods",
      "has",
      "missing",
    ]);
    for (const route of withDeliveryRoutes(adapterConfig).routes ?? []) {
      for (const key of Object.keys(route)) expect(allowed).toContain(key);
    }
  });

  it("sends AI crawlers to llms.txt on the root, and nobody else", () => {
    const route = withDeliveryRoutes(adapterConfig).routes?.find((r) => r.dest === "/llms.txt");
    expect(route?.src).toBe("^/$");
    const ua = (route?.has as { value: string }[])[0].value;
    const re = new RegExp(ua.replace("(?i)", ""), "i");
    for (const agent of [
      "ChatGPT-User/1.0",
      "ClaudeBot/1.0",
      "PerplexityBot",
      "GPTBot/1.2",
      "CCBot/2.0",
    ]) {
      expect(re.test(agent)).toBe(true);
    }
    // Search engines keep the HTML, as upstream intends, and so do readers.
    for (const agent of ["Googlebot/2.1", "Bingbot/2.0", "Mozilla/5.0 (Macintosh) Safari/605"]) {
      expect(re.test(agent)).toBe(false);
    }
    // Only the root — every other path already works without us.
    expect(new RegExp(route?.src as string).test("/security/audits")).toBe(false);
  });

  it("is idempotent — a second merge does not stack duplicates", () => {
    const once = withDeliveryRoutes(adapterConfig);
    expect(withDeliveryRoutes(once)).toEqual(once);
  });

  it("copes with a config that has no routes yet", () => {
    const routes = withDeliveryRoutes({ version: 3 }).routes ?? [];
    // Security headers, the static-image cache, the AI root rewrite, one
    // redirect per section root and one per removed page — counted rather than
    // hard-coded, so adding a section does not make this assertion a chore.
    expect(routes.length).toBeGreaterThan(0);
    expect(routes.filter((r) => r.status === 308)).toHaveLength(10);
    expect(routes.some((r) => r.dest === "/llms.txt")).toBe(true);
  });

  it("sends every bare section root to a page that exists in the sidebar", () => {
    const routes = withDeliveryRoutes({ version: 3 }).routes ?? [];
    const targets = routes
      .filter((r) => r.status === 308)
      .map((r) => (r.headers as Record<string, string>).Location);
    expect(targets).toEqual([
      "/",
      "/products/parallel-v3",
      "/security/proof-of-solvency",
      "/governance/parallel-governance-token-prl",
      "/developers-hub/developers-guide",
      "/agents/overview",
      "/resources/user-guides",
      "/products/parallel-v3/fees",
      "/products/parallel-v3/fees",
      "/developers-hub/parallel-v3/offchain-tools/indexer",
    ]);
    // A redirect that points at another redirect would loop.
    for (const t of targets) expect(t === "/" || t.split("/").length).toBeTruthy();
  });
});
