import http from "http";
import type { AddressInfo } from "net";
import { createApp } from "../app";

export type Json = Record<string, unknown>;

export type ApiResult = {
  status: number;
  json: Json;
};

export async function withTestServer<T>(
  run: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await run(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

export async function api(
  baseUrl: string,
  method: string,
  path: string,
  token?: string | null,
  body?: unknown,
): Promise<ApiResult> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as Json;
  return { status: res.status, json };
}
