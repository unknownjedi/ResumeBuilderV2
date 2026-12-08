import { describe, expect, it, vi } from "vitest";
import {
  RenderedHtmlNavigationError,
  renderHtmlWithPlaywright,
} from "@/server/documents/rendered-html";
import {
  createPinnedLookup,
  isPrivateOrReservedIp,
  safeFetchPublicUrl,
  stripSensitiveRedirectHeaders,
  type DnsLookupFn,
} from "@/server/security/ssrf";

vi.mock("node:dns/promises", () => ({
  default: {
    lookup: vi.fn(async () => [{ address: "127.0.0.1", family: 4 }]),
  },
}));

const PUBLIC_LOOKUP: DnsLookupFn = async () => [
  { address: "93.184.216.34", family: 4 },
];

function requestHeaders(init?: RequestInit): Record<string, string> {
  const headers = init?.headers;
  if (!headers) return {};
  if (headers instanceof Headers) {
    return Object.fromEntries(headers.entries());
  }
  if (Array.isArray(headers)) {
    return Object.fromEntries(headers);
  }
  return { ...(headers as Record<string, string>) };
}

describe("BUG-168: IPv6 ranges include 6to4 and IPv4-translated forms", () => {
  it("blocks 6to4 (2002::/16) even with a private embedded IPv4", () => {
    expect(isPrivateOrReservedIp("2002:7f00:1::1")).toBe(true);
    expect(isPrivateOrReservedIp("2002:0a00:1::1")).toBe(true);
    expect(isPrivateOrReservedIp("2002:a9fe:a9fe::1")).toBe(true);
  });

  it("blocks IPv4-mapped/translated private addresses", () => {
    expect(isPrivateOrReservedIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:10.0.0.5")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:0:a00:5")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:8.8.8.8")).toBe(false);
  });

  it("blocks private IPv4 inside NAT64 prefixes", () => {
    expect(isPrivateOrReservedIp("64:ff9b::a00:1")).toBe(true);
    expect(isPrivateOrReservedIp("64:ff9b::808:808")).toBe(false);
  });
});

describe("BUG-097 DNS rebinding pinning", () => {
  it("returns the validated address regardless of the requested hostname", () => {
    const lookup = createPinnedLookup([{ address: "93.184.216.34", family: 4 }]);
    const single = vi.fn();
    lookup("rebind.example.com", { family: 4 }, single);

    expect(single).toHaveBeenCalledWith(null, "93.184.216.34", 4);

    const all = vi.fn();
    lookup("rebind.example.com", { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [
      { address: "93.184.216.34", family: 4 },
    ]);
  });

  it("fails the lookup when no validated address is available", () => {
    const lookup = createPinnedLookup([]);
    const callback = vi.fn();
    lookup("rebind.example.com", {}, callback);
    expect(callback.mock.calls[0][0]).toBeInstanceOf(Error);
  });

  it("re-validates DNS on redirect hops and blocks a rebound private host", async () => {
    const lookup: DnsLookupFn = async (hostname) => {
      if (hostname === "internal.example") {
        return [{ address: "127.0.0.1", family: 4 }];
      }
      return [{ address: "93.184.216.34", family: 4 }];
    };

    const fetchImpl = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://internal.example/secret" },
      })
    );

    await expect(
      safeFetchPublicUrl("https://public.example/start", {
        lookup,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })
    ).rejects.toMatchObject({ code: "BLOCKED_HOST" });

    // The blocked hop was never fetched.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("BUG-100 cross-origin redirects", () => {
  it("strips sensitive headers and does not replay the body across origins", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        if (calls.length === 1) {
          return new Response(null, {
            status: 302,
            headers: { location: "https://other.example/next" },
          });
        }
        return new Response("ok", { status: 200 });
      }
    );

    await safeFetchPublicUrl("https://public.example/start", {
      method: "POST",
      body: JSON.stringify({ secret: true }),
      headers: {
        Authorization: "Bearer token",
        Cookie: "session=1",
        "X-Trace-Id": "keep-me",
        "Content-Type": "application/json",
      },
      lookup: PUBLIC_LOOKUP,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(calls).toHaveLength(2);
    const second = calls[1];
    expect(second.init?.method).toBe("GET");
    expect(second.init?.body).toBeUndefined();

    const headers = requestHeaders(second.init);
    expect(headers["X-Trace-Id"]).toBe("keep-me");
    expect(headers.Authorization).toBeUndefined();
    expect(headers.Cookie).toBeUndefined();
  });

  it("refuses to replay a non-idempotent body on a cross-origin 307", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(null, {
        status: 307,
        headers: { location: "https://other.example/next" },
      })
    );

    await expect(
      safeFetchPublicUrl("https://public.example/start", {
        method: "POST",
        body: "{}",
        lookup: PUBLIC_LOOKUP,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })
    ).rejects.toMatchObject({ code: "BLOCKED_HOST" });
  });

  it("keeps headers on a same-origin redirect", async () => {
    const calls: Array<RequestInit | undefined> = [];
    const fetchImpl = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        calls.push(init);
        if (calls.length === 1) {
          return new Response(null, {
            status: 302,
            headers: { location: "/next" },
          });
        }
        return new Response("ok", { status: 200 });
      }
    );

    await safeFetchPublicUrl("https://public.example/start", {
      headers: { Authorization: "Bearer token" },
      lookup: PUBLIC_LOOKUP,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(requestHeaders(calls[1]).Authorization).toBe("Bearer token");
  });

  it("removes every sensitive header in the blocklist", () => {
    expect(
      stripSensitiveRedirectHeaders({
        Authorization: "a",
        COOKIE: "b",
        "Proxy-Authorization": "c",
        "X-Api-Key": "d",
        Accept: "application/json",
      })
    ).toEqual({ Accept: "application/json" });
  });
});

describe("BUG-051: rendered HTML rejects a DNS-private host before launching", () => {
  it("refuses a hostname that resolves to loopback", async () => {
    // `node:dns/promises` is mocked at the top of this file to return 127.0.0.1.
    await expect(
      renderHtmlWithPlaywright("https://127-0-0-1.nip.io/careers")
    ).rejects.toBeInstanceOf(RenderedHtmlNavigationError);
  });
});
