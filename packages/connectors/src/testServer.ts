// A local stand-in for a provider's API, for the clients' tests: nothing reaches the real service.
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  // The body as UTF-8 text, and as it was sent.
  body: string;
  bytes: Buffer;
}

export type UpstreamHandler = (req: RecordedRequest, res: ServerResponse) => void;

// Listens on 127.0.0.1 and hands every request to `onRequest` once its body is read.
export async function startUpstream(onRequest: UpstreamHandler): Promise<{ server: Server; origin: string }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const bytes = Buffer.concat(chunks);
      const recorded = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: bytes.toString(),
        bytes,
      };
      onRequest(recorded, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

export async function stopUpstream(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

// An origin nothing listens on: a server's, once it has stopped.
export async function closedOrigin(): Promise<string> {
  const { server, origin } = await startUpstream(() => undefined);
  await stopUpstream(server);
  return origin;
}

export function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}
