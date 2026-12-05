# Native Python implementations of the middleware in sdk/index.ts.


def bearer(request, call_next, ctx):
    return call_next(request.with_header("authorization", "Bearer " + ctx.config["api_key"]))
