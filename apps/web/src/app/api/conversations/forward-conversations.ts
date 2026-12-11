const requestHeaders = ["content-length", "content-type", "cookie", "origin"];
const responseHeaders = ["cache-control", "content-type", "retry-after", "x-accel-buffering"];

function pickHeaders(source: Headers, names: string[]): Headers {
  const headers = new Headers();
  for (const name of names) {
    const value = source.get(name);
    if (value !== null) headers.set(name, value);
  }
  return headers;
}

export async function forwardConversations(request: Request): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  const destination = new URL(process.env.API_INTERNAL_URL ?? "http://localhost:4000");
  destination.pathname = pathname;
  destination.search = search;

  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers: pickHeaders(request.headers, requestHeaders),
    cache: "no-store",
    redirect: "manual",
    signal: request.signal,
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body;
    init.duplex = "half";
  }

  let upstream: Response;
  try {
    upstream = await fetch(destination, init);
  } catch {
    return Response.json(
      { error: { code: "API_UNAVAILABLE", message: "Conversation service unavailable" } },
      { status: 502 },
    );
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: pickHeaders(upstream.headers, responseHeaders),
  });
}
