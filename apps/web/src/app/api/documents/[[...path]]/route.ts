export const runtime = "nodejs";

const requestHeaders = ["content-length", "content-type", "cookie", "origin", "range"];
const responseHeaders = [
  "accept-ranges",
  "cache-control",
  "content-disposition",
  "content-range",
  "content-type",
  "x-content-type-options",
];

function pickHeaders(source: Headers, names: string[]): Headers {
  const headers = new Headers();
  for (const name of names) {
    const value = source.get(name);
    if (value !== null) headers.set(name, value);
  }
  return headers;
}

async function forwardDocuments(request: Request): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  const destination = new URL(process.env.API_INTERNAL_URL ?? "http://localhost:4000");
  destination.pathname = pathname;
  destination.search = search;

  // Forward the incoming stream directly so large uploads keep backpressure.
  const init: RequestInit & { duplex: "half" } = {
    method: request.method,
    headers: pickHeaders(request.headers, requestHeaders),
    body: request.body,
    duplex: "half",
    cache: "no-store",
    redirect: "manual",
    signal: request.signal,
  };

  let upstream: Response;
  try {
    upstream = await fetch(destination, init);
  } catch {
    return Response.json(
      { error: { code: "API_UNAVAILABLE", message: "Document service unavailable" } },
      { status: 502 },
    );
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: pickHeaders(upstream.headers, responseHeaders),
  });
}

export {
  forwardDocuments as DELETE,
  forwardDocuments as GET,
  forwardDocuments as HEAD,
  forwardDocuments as POST,
};
