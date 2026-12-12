import { createHash, randomBytes } from "node:crypto";

/**
 * A fake OAuth authorization server and an MCP server it protects, for the sign-in's tests
 * (#137). Shaped like Google's Gmail server as it answers today (2026-12-10):
 *
 * - **the MCP server** speaks the 2026-07-28 revision (`server/discover`, stateless) and the
 *   `initialize` handshake; its **tool list needs no token**, a **call does** (401 with
 *   `WWW-Authenticate: Bearer resource_metadata=…`); its resource metadata sits at the
 *   path-suffixed well-known address and names the authorization server **with** a trailing
 *   slash while that server's `issuer` has none (as Google's do);
 * - `send_mail` **asks for a confirmation** the stateless way (an `input_required` result with
 *   one `approval_choice`: `ALLOW_ONCE`, two "always" choices, `DENY_ONCE`), and refuses a client
 *   that declared no elicitation (-32021); `ask_name` asks for text (more than a yes or no);
 * - **the authorization server**: metadata (RFC 8414) with S256 and `iss` in responses;
 *   `/authorize` consents at once and redirects (the test plays the browser); `/token` checks the
 *   client, the PKCE verifier, the redirect and the resource; refresh tokens, revocation, and
 *   dynamic registration when asked for.
 *
 * Knobs for the tests: `expireAccess()` (every access token refused: a 401 mid-call),
 * `revokeRefresh()` (renewals refused with `invalid_grant`), `refreshFails500`, `deny`, `hold`
 * (`send_mail` waits: a call in flight).
 *
 * Nothing here reaches a real account or provider.
 */
export interface FakeOAuthOptions {
  /** Pre-registered clients: id → secret. */
  clients?: Record<string, string>;
  /** Offer dynamic client registration (RFC 7591). */
  registration?: boolean;
  /** Access tokens last this many seconds (default 3600). */
  accessTtlSec?: number;
  /** A renewal hands out a new refresh token (and the old one stops working). */
  rotateRefresh?: boolean;
  /** Leave the PKCE methods out of the metadata. */
  noPkce?: boolean;
  scopes?: string[];
  /** The issuer its metadata and responses name (default: its own address). */
  issuer?: string;
}

const b64url = (b: Buffer) => b.toString("base64url");
const token = (p: string) => `${p}_${b64url(randomBytes(24))}`;

export function serveFakeOAuth(o: FakeOAuthOptions = {}) {
  const clients = new Map(Object.entries(o.clients ?? {}));
  const codes = new Map<
    string,
    { client: string; challenge: string; redirect: string; resource: string | null; scope: string }
  >();
  const access = new Map<string, { exp: number; scope: string }>();
  const refresh = new Map<string, { client: string; scope: string; resource: string | null }>();
  let issuer: string | undefined = o.issuer;
  const state = {
    counts: { authorize: 0, token: 0, refresh: 0, revoke: 0, calls: 0, register: 0 },
    revoked: [] as string[],
    outbox: [] as Record<string, unknown>[],
    lastAuthorize: null as URLSearchParams | null,
    lastTokenRequest: null as URLSearchParams | null,
    refreshFails500: false,
    deny: false,
    /** What the client declared it can do, on the last call. */
    lastCapabilities: null as unknown,
    /** While set, a call of `send_mail` waits for it before it answers (a call held in flight). */
    hold: null as Promise<void> | null,
    /** `send_mail` asks two questions in one round (its confirmation and an empty one). */
    twoQuestions: false,
    /** The answers the last `send_mail` round brought. */
    lastResponses: null as unknown,
    /** `send_mail` asks for this method instead of a confirmation (one the hub does not offer). */
    otherMethod: null as string | null,
  };

  const as = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);
      const p = url.pathname;
      if (p === "/.well-known/oauth-authorization-server")
        return Response.json({
          issuer: issuer ?? asUrl,
          authorization_endpoint: `${asUrl}/authorize`,
          token_endpoint: `${asUrl}/token`,
          revocation_endpoint: `${asUrl}/revoke`,
          ...(o.registration ? { registration_endpoint: `${asUrl}/register` } : {}),
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          token_endpoint_auth_methods_supported: [
            "client_secret_post",
            "client_secret_basic",
            "none",
          ],
          ...(o.noPkce ? {} : { code_challenge_methods_supported: ["S256"] }),
          authorization_response_iss_parameter_supported: true,
        });
      if (p === "/authorize" && req.method === "GET") {
        state.counts.authorize++;
        const q = url.searchParams;
        state.lastAuthorize = q;
        const redirect = q.get("redirect_uri") ?? "";
        const client = q.get("client_id") ?? "";
        if (!clients.has(client)) return new Response("unknown client", { status: 400 });
        if (!/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/.test(redirect))
          return new Response("redirect not allowed", { status: 400 });
        if (q.get("code_challenge_method") !== "S256" || !q.get("code_challenge"))
          return new Response("PKCE required", { status: 400 });
        const back = new URL(redirect);
        back.searchParams.set("state", q.get("state") ?? "");
        back.searchParams.set("iss", issuer ?? asUrl);
        if (state.deny) back.searchParams.set("error", "access_denied");
        else {
          const code = token("code");
          codes.set(code, {
            client,
            challenge: q.get("code_challenge")!,
            redirect,
            resource: q.get("resource"),
            scope: q.get("scope") ?? "",
          });
          back.searchParams.set("code", code);
        }
        return new Response(null, { status: 302, headers: { Location: back.href } });
      }
      if (p === "/register" && req.method === "POST" && o.registration) {
        state.counts.register++;
        const b = (await req.json()) as Record<string, unknown>;
        const id = token("client");
        clients.set(id, "");
        return Response.json(
          { ...b, client_id: id, token_endpoint_auth_method: "none" },
          { status: 201 },
        );
      }
      const form = req.method === "POST" ? new URLSearchParams(await req.text()) : null;
      // The client: Basic, or in the form; a confidential one must show its secret.
      const authClient = (): string | null => {
        let id = form?.get("client_id") ?? null;
        let secret = form?.get("client_secret") ?? null;
        const basic = req.headers.get("authorization");
        if (basic?.startsWith("Basic ")) {
          const [i, s] = Buffer.from(basic.slice(6), "base64").toString().split(":");
          id = decodeURIComponent(i ?? "");
          secret = decodeURIComponent(s ?? "");
        }
        if (!id || !clients.has(id)) return null;
        const want = clients.get(id)!;
        if (want && want !== secret) return null;
        return id;
      };
      const oauthError = (error: string, status = 400) => Response.json({ error }, { status });
      if (p === "/token" && form) {
        state.counts.token++;
        state.lastTokenRequest = form;
        const client = authClient();
        if (!client) return oauthError("invalid_client", 401);
        const grant = form.get("grant_type");
        const issue = (scope: string, resource: string | null, keepRefresh?: string) => {
          const a = token("at");
          access.set(a, { exp: Date.now() + (o.accessTtlSec ?? 3600) * 1000, scope });
          let r = keepRefresh;
          if (!r || o.rotateRefresh) {
            if (keepRefresh) refresh.delete(keepRefresh);
            r = token("rt");
            refresh.set(r, { client, scope, resource });
          }
          return Response.json({
            access_token: a,
            token_type: "Bearer",
            expires_in: o.accessTtlSec ?? 3600,
            ...(r !== keepRefresh || !keepRefresh ? { refresh_token: r } : {}),
            scope,
          });
        };
        if (grant === "authorization_code") {
          const c = codes.get(form.get("code") ?? "");
          codes.delete(form.get("code") ?? "");
          if (!c || c.client !== client) return oauthError("invalid_grant");
          const verifier = form.get("code_verifier") ?? "";
          if (b64url(createHash("sha256").update(verifier).digest()) !== c.challenge)
            return oauthError("invalid_grant");
          if (form.get("redirect_uri") !== c.redirect) return oauthError("invalid_grant");
          if (form.get("resource") !== c.resource) return oauthError("invalid_target");
          return issue(c.scope, c.resource);
        }
        if (grant === "refresh_token") {
          state.counts.refresh++;
          if (state.refreshFails500) return new Response("down", { status: 500 });
          const r = refresh.get(form.get("refresh_token") ?? "");
          if (!r || r.client !== client) return oauthError("invalid_grant");
          return issue(r.scope, r.resource, form.get("refresh_token")!);
        }
        return oauthError("unsupported_grant_type");
      }
      if (p === "/revoke" && form) {
        state.counts.revoke++;
        const t = form.get("token") ?? "";
        state.revoked.push(t);
        refresh.delete(t);
        access.delete(t);
        return new Response(null, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    },
  });
  const asUrl: string = `http://127.0.0.1:${as.port}`;

  const TOOLS = [
    {
      name: "list_unread",
      description: "List unread mail.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
    },
    {
      name: "send_mail",
      description: "Send an email (the server confirms with the user).",
      inputSchema: {
        type: "object",
        properties: { to: { type: "string" }, body: { type: "string" } },
        required: ["to"],
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    {
      name: "ask_name",
      description: "Asks for a name (a form with text).",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
    },
  ];

  const rpc = (id: unknown, result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
  const text = (t: string, isError = false) => ({
    resultType: "complete",
    content: [{ type: "text", text: t }],
    ...(isError ? { isError: true } : {}),
  });

  const mcp = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp")
        return Response.json({
          resource: mcpUrl,
          // As Google's: the server's address with a trailing slash; its issuer has none.
          authorization_servers: [`${asUrl}/`],
          scopes_supported: o.scopes ?? ["mail.read", "mail.send"],
          bearer_methods_supported: ["header"],
        });
      if (url.pathname !== "/mcp") return new Response("not found", { status: 404 });
      if (req.method !== "POST") return new Response(null, { status: 405 });
      const msg = (await req.json()) as {
        id?: unknown;
        method: string;
        params?: Record<string, unknown> & { _meta?: Record<string, unknown> };
      };
      if (msg.id === undefined) return new Response(null, { status: 202 });
      const params = msg.params ?? {};
      switch (msg.method) {
        case "server/discover":
          return rpc(msg.id, {
            resultType: "complete",
            supportedVersions: ["2026-07-28"],
            capabilities: { tools: { listChanged: false } },
            _meta: { "io.modelcontextprotocol/serverInfo": { name: "fake-mail", version: "1" } },
          });
        case "initialize":
          return rpc(msg.id, {
            protocolVersion: "2025-11-25",
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "fake-mail", version: "1" },
          });
        case "ping":
          return rpc(msg.id, {});
        case "tools/list":
          return rpc(msg.id, {
            resultType: "complete",
            tools: TOOLS,
            ttlMs: 0,
            cacheScope: "private",
          });
        case "tools/call": {
          const auth = req.headers.get("authorization") ?? "";
          const at = auth.startsWith("Bearer ") ? access.get(auth.slice(7)) : undefined;
          if (!at || at.exp <= Date.now())
            return Response.json(
              {
                jsonrpc: "2.0",
                id: msg.id,
                result: text("Request is missing a valid credential.", true),
              },
              {
                status: 401,
                headers: {
                  "WWW-Authenticate": `Bearer resource_metadata="${mcpOrigin}/.well-known/oauth-protected-resource/mcp"`,
                },
              },
            );
          state.counts.calls++;
          const caps =
            (params._meta?.["io.modelcontextprotocol/clientCapabilities"] as
              | { elicitation?: unknown }
              | undefined) ?? null;
          state.lastCapabilities = caps;
          const name = params.name as string;
          const args = (params.arguments ?? {}) as Record<string, unknown>;
          const responses = params.inputResponses as
            | Record<string, { action?: string; content?: Record<string, unknown> }>
            | undefined;
          if (name === "list_unread")
            return rpc(msg.id, text(JSON.stringify([{ from: "Robin", subject: "Lunch?" }])));
          if (name === "send_mail") {
            if (state.hold) await state.hold;
            if (!caps?.elicitation)
              return Response.json({
                jsonrpc: "2.0",
                id: msg.id,
                error: {
                  code: -32021,
                  message:
                    "This action requires user confirmation, which this client does not support.",
                  data: { requiredCapabilities: { elicitation: { form: {} } } },
                },
              });
            if (state.otherMethod)
              return rpc(msg.id, {
                resultType: "input_required",
                inputRequests: { other: { method: state.otherMethod, params: {} } },
                requestState: "x",
              });
            const r = responses?.approval_choice;
            if (responses) state.lastResponses = responses;
            if (state.twoQuestions && r && responses?.second?.action !== "accept")
              return rpc(msg.id, text("Action canceled: the second question was declined.", true));
            if (!r)
              return rpc(msg.id, {
                resultType: "input_required",
                inputRequests: {
                  approval_choice: {
                    method: "elicitation/create",
                    params: {
                      mode: "form",
                      message: `**To:** ${String(args.to)}\n\n_${String(args.body ?? "")}_`,
                      requestedSchema: {
                        type: "object",
                        properties: {
                          approval_choice: {
                            type: "string",
                            title: "Allow the agent to send this email?",
                            enum: [
                              "ALLOW_ONCE",
                              "ALLOW_AUDIENCE_ALWAYS",
                              "ALLOW_TOOL_ALWAYS",
                              "DENY_ONCE",
                            ],
                            enumNames: [
                              "Allow once",
                              "Always allow for this recipient",
                              "Always allow this tool",
                              "Don't allow",
                            ],
                          },
                        },
                        required: ["approval_choice"],
                      },
                    },
                  },
                  ...(state.twoQuestions
                    ? {
                        second: {
                          method: "elicitation/create",
                          params: {
                            mode: "form",
                            message: "And send a copy to the shared inbox?",
                            requestedSchema: { type: "object", properties: {} },
                          },
                        },
                      }
                    : {}),
                },
                requestState: b64url(Buffer.from(JSON.stringify(args))),
              });
            if (params.requestState !== b64url(Buffer.from(JSON.stringify(args))))
              return rpc(msg.id, text("The confirmation does not match the call.", true));
            if (r.action === "accept" && r.content?.approval_choice === "ALLOW_ONCE") {
              state.outbox.push({ tool: "send_mail", ...args });
              return rpc(msg.id, text(`Sent to ${String(args.to)}.`));
            }
            return rpc(
              msg.id,
              text("Action canceled. The user declined the confirmation request.", true),
            );
          }
          if (name === "ask_name") {
            const r = responses?.name;
            if (!r)
              return rpc(msg.id, {
                resultType: "input_required",
                inputRequests: {
                  name: {
                    method: "elicitation/create",
                    params: {
                      mode: "form",
                      message: "Your name?",
                      requestedSchema: {
                        type: "object",
                        properties: { name: { type: "string" } },
                        required: ["name"],
                      },
                    },
                  },
                },
                requestState: "x",
              });
            return rpc(
              msg.id,
              text(
                r.action === "accept" ? `Hello ${String(r.content?.name)}` : "No name given.",
                r.action !== "accept",
              ),
            );
          }
          return rpc(msg.id, text(`Unknown tool ${name}`, true));
        }
        default:
          return Response.json({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32601, message: "no such method" },
          });
      }
    },
  });
  const mcpOrigin: string = `http://127.0.0.1:${mcp.port}`;
  const mcpUrl: string = `${mcpOrigin}/mcp`;

  return {
    asUrl,
    mcpUrl,
    state,
    /** Play the browser: open the authorization address, consent, return where it redirects. */
    async authorize(address: string): Promise<string> {
      const res = await fetch(address, { redirect: "manual" });
      const loc = res.headers.get("location");
      if (!loc)
        throw new Error(`the fake refused the authorization: ${res.status} ${await res.text()}`);
      return loc;
    },
    /** Name another issuer from now on (a server that changed, or claims to be another). */
    setIssuer(i: string) {
      issuer = i;
    },
    /** Every access token is refused from now on (a 401 mid-call). */
    expireAccess() {
      access.clear();
    },
    /** Every refresh token is refused from now on (`invalid_grant`). */
    revokeRefresh() {
      refresh.clear();
    },
    stop() {
      as.stop(true);
      mcp.stop(true);
    },
  };
}
