import { describe, it, expect } from "vitest";
import { assertSafeFetchUrl } from "./ssrfGuard";

describe("SSRF guard", () => {
  it("allows public http(s) URLs", () => {
    expect(assertSafeFetchUrl("https://example.com/feed.xml")).toBe("https://example.com/feed.xml");
    expect(assertSafeFetchUrl("http://93.184.216.34/")).toBe("http://93.184.216.34/");
  });

  it("rejects non-http(s) schemes", () => {
    expect(() => assertSafeFetchUrl("file:///etc/passwd")).toThrow();
    expect(() => assertSafeFetchUrl("ftp://example.com/")).toThrow();
  });

  it("rejects localhost and internal hostnames", () => {
    expect(() => assertSafeFetchUrl("http://localhost:8080/")).toThrow();
    expect(() => assertSafeFetchUrl("http://metadata.google.internal/")).toThrow();
    expect(() => assertSafeFetchUrl("http://printer.local/")).toThrow();
  });

  it("rejects private and metadata IPv4 literals", () => {
    for (const url of [
      "http://127.0.0.1/",
      "http://10.0.0.5/",
      "http://172.16.0.1/",
      "http://192.168.1.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://0.0.0.0/",
      "http://100.64.0.1/",
    ]) {
      expect(() => assertSafeFetchUrl(url)).toThrow();
    }
  });

  it("rejects private IPv6 and IPv4-mapped IPv6 literals", () => {
    for (const url of [
      "http://[::1]/",
      "http://[::]/",
      "http://[fc00::1]/",
      "http://[fd12:3456::1]/",
      "http://[fe80::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:169.254.169.254]/",
      "http://[::ffff:10.0.0.1]/",
    ]) {
      expect(() => assertSafeFetchUrl(url)).toThrow();
    }
  });

  it("allows public IPv4-mapped IPv6", () => {
    expect(() => assertSafeFetchUrl("http://[::ffff:93.184.216.34]/")).not.toThrow();
  });
});
