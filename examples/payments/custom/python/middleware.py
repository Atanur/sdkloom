# Native Python implementations of the middleware in sdk/index.ts.
# sdkloom copies this file into the generated package; keep the behaviour identical to the TypeScript version.


def timing(request, call_next, ctx):
    start = ctx.clock.now()
    response = call_next(request)
    ctx.emit("http.request", {"operation": ctx.operation.name, "status": response.status, "ms": ctx.clock.now() - start})
    return response


def bearer(request, call_next, ctx):
    return call_next(request.with_header("authorization", "Bearer " + ctx.config["api_key"]))


def retry(request, call_next, ctx):
    max_retries = ctx.config.get("max_retries")
    if max_retries is None:
        max_retries = 2
    response = call_next(request)
    attempt = 1
    while attempt <= max_retries and (response.status == 429 or response.status >= 500):
        ctx.clock.sleep(100 * 2 ** (attempt - 1))
        ctx.emit("retry", {"operation": ctx.operation.name, "attempt": attempt, "status": response.status})
        response = call_next(request)
        attempt += 1
    return response
