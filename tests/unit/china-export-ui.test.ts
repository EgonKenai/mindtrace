import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  ChinaAccountExportSection,
  ChinaExportClientError,
  mapExportErrorMessage,
  parseSafeExportFilename,
  requestAccountExport,
  triggerExportBlobDownload,
  type ExportDownloadRuntime,
} from "@/features/china-auth/panel";
import { cnAuth } from "@/i18n/messages/cn-auth";

describe("ChinaAccountExportSection UI & client helpers (offline)", () => {
  it("fetches CSRF token and posts to /api/cn/account/export with same-origin and no-store", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const exportJson = JSON.stringify({
      schemaVersion: "mindtrace.cn.export.v1",
      exportedAt: "2026-11-26T06:00:00.000Z",
    });

    const mockFetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, init });
        if (url === "/api/cn/auth/session") {
          return Response.json({ csrf: "synthetic-export-csrf" });
        }
        if (url === "/api/cn/account/export") {
          return new Response(exportJson, {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Content-Disposition":
                'attachment; filename="mindtrace-export-2026-11-26.json"',
              "Cache-Control": "private, no-store",
            },
          });
        }
        return new Response(null, { status: 404 });
      },
    ) as unknown as typeof fetch;

    const result = await requestAccountExport(mockFetch);
    expect(result.filename).toBe("mindtrace-export-2026-11-26.json");
    expect(await result.blob.text()).toBe(exportJson);

    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("/api/cn/auth/session");
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].init?.credentials).toBe("same-origin");
    expect(calls[0].init?.cache).toBe("no-store");

    expect(calls[1].url).toBe("/api/cn/account/export");
    expect(calls[1].init?.method).toBe("POST");
    expect(calls[1].init?.credentials).toBe("same-origin");
    expect(calls[1].init?.cache).toBe("no-store");
    expect(calls[1].init?.body).toBe("{}");
    expect(
      (calls[1].init?.headers as Record<string, string>)["x-mindtrace-csrf"],
    ).toBe("synthetic-export-csrf");
    expect(
      (calls[1].init?.headers as Record<string, string>)["Content-Type"],
    ).toBe("application/json");
  });

  it("rejects non-JSON responses and session failures with ChinaExportClientError", async () => {
    const unauthSessionFetch = vi.fn(async () => {
      return new Response(null, { status: 401 });
    }) as unknown as typeof fetch;

    await expect(requestAccountExport(unauthSessionFetch)).rejects.toEqual(
      new ChinaExportClientError("UNAUTHENTICATED"),
    );

    const revokedSessionFetch = vi.fn(async () => {
      return Response.json({ error: "AUTHENTICATION_FAILED" }, { status: 400 });
    }) as unknown as typeof fetch;

    await expect(requestAccountExport(revokedSessionFetch)).rejects.toEqual(
      new ChinaExportClientError("UNAUTHENTICATED"),
    );

    const unavailableSessionFetch = vi.fn(async () => {
      return new Response(null, { status: 503 });
    }) as unknown as typeof fetch;

    await expect(requestAccountExport(unavailableSessionFetch)).rejects.toEqual(
      new ChinaExportClientError("UNAVAILABLE"),
    );

    const htmlResponseFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/cn/auth/session") {
        return Response.json({ csrf: "synthetic-export-csrf" });
      }
      return new Response("<html>not json</html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }) as unknown as typeof fetch;

    await expect(requestAccountExport(htmlResponseFetch)).rejects.toEqual(
      new ChinaExportClientError("UNAVAILABLE"),
    );
  });

  it("parses safe Content-Disposition filenames and falls back on unsafe or missing values", () => {
    expect(
      parseSafeExportFilename(
        'attachment; filename="mindtrace-export-20261126.json"',
      ),
    ).toBe("mindtrace-export-20261126.json");
    expect(
      parseSafeExportFilename(
        "attachment; filename=mindtrace-export-20261126.json",
      ),
    ).toBe("mindtrace-export-20261126.json");

    expect(parseSafeExportFilename(null)).toBe("mindtrace-export.json");
    expect(
      parseSafeExportFilename('attachment; filename="../escape.json"'),
    ).toBe("mindtrace-export.json");
    expect(
      parseSafeExportFilename('attachment; filename="evil\\path.json"'),
    ).toBe("mindtrace-export.json");
    expect(
      parseSafeExportFilename('attachment; filename="bad;header.json"'),
    ).toBe("mindtrace-export.json");
    expect(parseSafeExportFilename('attachment; filename="script.html"')).toBe(
      "mindtrace-export.json",
    );
    expect(
      parseSafeExportFilename(`attachment; filename="${"a".repeat(124)}.json"`),
    ).toBe("mindtrace-export.json");
  });

  it("triggers blob download with sanitized filename and always revokes object URL", () => {
    const blob = new Blob(['{"ok":true}'], { type: "application/json" });
    const events: string[] = [];

    const runtime: ExportDownloadRuntime = {
      createObjectURL: vi.fn(() => {
        events.push("create");
        return "blob:https://cn.mindtrace.example/synthetic-id";
      }),
      triggerAnchor: vi.fn((url, filename) => {
        events.push(`anchor:${url}:${filename}`);
      }),
      revokeObjectURL: vi.fn((url) => {
        events.push(`revoke:${url}`);
      }),
    };

    triggerExportBlobDownload(
      { filename: "mindtrace-export-2026-11-26.json", blob },
      runtime,
    );
    expect(events).toEqual([
      "create",
      "anchor:blob:https://cn.mindtrace.example/synthetic-id:mindtrace-export-2026-11-26.json",
      "revoke:blob:https://cn.mindtrace.example/synthetic-id",
    ]);

    const failingRuntime: ExportDownloadRuntime = {
      createObjectURL: vi.fn(() => "blob:https://cn.mindtrace.example/fail-id"),
      triggerAnchor: vi.fn(() => {
        throw new Error("synthetic click failure");
      }),
      revokeObjectURL: vi.fn(),
    };

    expect(() =>
      triggerExportBlobDownload(
        { filename: "../evil.json", blob },
        failingRuntime,
      ),
    ).toThrow("synthetic click failure");
    expect(failingRuntime.triggerAnchor).toHaveBeenCalledWith(
      "blob:https://cn.mindtrace.example/fail-id",
      "mindtrace-export.json",
    );
    expect(failingRuntime.revokeObjectURL).toHaveBeenCalledWith(
      "blob:https://cn.mindtrace.example/fail-id",
    );
  });

  it("maps export API error codes to Simplified Chinese copy without leaking raw errors", async () => {
    const codes = [
      "RECENT_AUTH_REQUIRED",
      "ACCOUNT_NOT_ACTIVE",
      "EXPORT_LIMIT_EXCEEDED",
      "EXPORT_PAYLOAD_TOO_LARGE",
      "UNAUTHENTICATED",
      "UNAVAILABLE",
    ] as const;

    for (const code of codes) {
      const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/cn/auth/session") {
          return Response.json({ csrf: "synthetic-export-csrf" });
        }
        return Response.json({ error: { code } }, { status: 403 });
      }) as unknown as typeof fetch;

      await expect(requestAccountExport(mockFetch)).rejects.toEqual(
        new ChinaExportClientError(code),
      );
      expect(mapExportErrorMessage(code)).toBe(cnAuth.export.errors[code]);
    }

    expect(mapExportErrorMessage("UNEXPECTED_INTERNAL_ERROR")).toBe(
      cnAuth.export.errors.UNAVAILABLE,
    );
  });

  it("renders Simplified Chinese export section copy statically", () => {
    const html = renderToStaticMarkup(createElement(ChinaAccountExportSection));
    expect(html).toContain('id="cn-account-export-heading"');
    expect(html).toContain(cnAuth.export.title);
    expect(html).toContain(cnAuth.export.description);
    expect(html).toContain(cnAuth.export.recentAuthHint);
    expect(html).toContain(cnAuth.export.downloadButton);
    expect(html).not.toContain("disabled");
  });

  it("keeps China auth panel isolated from server and Firebase modules", () => {
    const panelSource = readFileSync(
      "src/features/china-auth/panel.tsx",
      "utf8",
    );
    expect(panelSource).not.toContain("@/server/");
    expect(panelSource).not.toContain("firebase");
    expect(panelSource).not.toContain("cloudbase-cam-v3");
    expect(panelSource).toContain("<ChinaAccountExportSection />");
  });
});
