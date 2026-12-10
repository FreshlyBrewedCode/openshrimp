import { describe, expect, test } from "bun:test";
import { isSignInReturn, matchesRedirect } from "./sign-in.ts";

describe("a sign-in that comes back to the app", () => {
  test("only a page of the app's origin with the provider's state and a code (or an error)", () => {
    const o = "https://hub.example";
    expect(isSignInReturn("https://hub.example/app/?code=1&state=2", o)).toBe(true);
    expect(isSignInReturn("https://hub.example/app/?error=access_denied&state=2", o)).toBe(true);
    expect(isSignInReturn("https://hub.example/app/?code=1", o)).toBe(false);
    expect(isSignInReturn("https://hub.example/app/#join=abc", o)).toBe(false);
    expect(isSignInReturn("https://evil.example/app/?code=1&state=2", o)).toBe(false);
  });

  test("an address belongs to the sign-in whose redirect has its origin and path", () => {
    const r = "https://hub.example/app/signed-in";
    expect(matchesRedirect("https://hub.example/app/signed-in?code=1&state=2", r)).toBe(true);
    expect(matchesRedirect("https://hub.example/app/other?code=1&state=2", r)).toBe(false);
    expect(matchesRedirect("http://127.0.0.1:7970/oauth/callback?code=1&state=2", r)).toBe(false);
    expect(matchesRedirect("not an address", r)).toBe(false);
  });
});
