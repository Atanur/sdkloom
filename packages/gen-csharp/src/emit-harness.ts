// The program `sdkloom test` runs against a generated C# SDK: it reads a plan on stdin and prints observations.
// Scenarios: a local TcpListener server answers as the scenario says and the program calls the operation with the
// scenario's arguments. Round-trips: every schema sample is decoded and encoded again.

import type { CodeWriter } from "@sdkloom/codegen";
import { pagedItems, type Ir, type Operation, type TypeNode } from "@sdkloom/ir";
import { configFields, kindOf, methodName, paramsType, resultKind } from "./emit-client.ts";
import { webhookMethod, webhooksClass } from "./emit-webhooks.ts";
import { logicClass } from "./generate.ts";
import { csharp, decoder, encoder, isValueType, nullableEncoder, pascal, pathParamName, str, typeName } from "./names.ts";

/** The item type of a paginated operation, or undefined. */
function itemsType(ir: Ir, operation: Operation): TypeNode | undefined {
  return operation.paginate === undefined ? undefined : pagedItems(ir, operation).item;
}

function emitCall(writer: CodeWriter, ir: Ir, operation: Operation): void {
  writer.line(`case ${str(operation.name)}:`).line("{").indent((body) => {
    const call: string[] = [];
    operation.params
      .filter((param) => param.in === "path")
      .forEach((param) => {
        body.line(`var ${pathParamName(param.name)} = Arg(args, ${str(param.name)}, ${decoder(ir, param.type, "args")});`);
        call.push(pathParamName(param.name));
      });
    const kind = kindOf(operation.body);
    if (kind === "json") {
      body.line(`var body = Arg(args, "body", ${decoder(ir, operation.body as TypeNode, "args")});`);
      call.push("body");
    } else if (kind === "multipart") {
      // A multipart body is described as parts; files are sent as UTF-8 bytes.
      body.line("var body = new MultipartForm();");
      body.line('foreach (var part in (args.Get("body")?.Get("parts") ?? Json.Array()).Items)').line("{").indent((loop) => {
        loop.line('var name = part.Get("name")?.AsString() ?? "";');
        loop.line('var value = part.Get("value")?.AsString() ?? "";');
        loop.line('var filename = part.Get("filename")?.AsString();');
        loop.line('body = filename == null ? body.Field(name, value) : body.File(name, filename, part.Get("contentType")?.AsString(), System.Text.Encoding.UTF8.GetBytes(value));');
      });
      body.line("}");
      call.push("body");
    } else if (kind === "stream") {
      body.line('var body = new System.IO.MemoryStream(Js.Utf8(Arg(args, "body", Decode.String)));');
      call.push("body");
    } else if (kind !== undefined) {
      body.line('var body = Js.Utf8(Arg(args, "body", Decode.String));');
      call.push("body");
    }
    const named = operation.params.filter((param) => param.in !== "path");
    if (named.length > 0) {
      body.line(`var parameters = new ${paramsType(operation)}();`);
      named.forEach((param) => {
        body.line(`if (args.Get(${str(param.name)}) != null)`).line("{").indent((branch) => branch.line(`parameters.${pascal(param.name)} = Arg(args, ${str(param.name)}, ${decoder(ir, param.type, "args")});`)).line("}");
      });
      call.push("parameters");
    }
    const items = itemsType(ir, operation);
    if (items !== undefined) {
      // all: the operation's iterator over every page.
      body.line("if (all)").line("{").indent((branch) => {
        branch.line("var items = new List<Json>();");
        branch.line(`await foreach (var item in client.${pascal(operation.name)}AllAsync(${call.join(", ")}))`).line("{").indent((loop) => loop.line(`items.Add(${encoder(ir, items, "item")});`)).line("}");
        branch.line("return Json.Array(items);");
      });
      body.line("}");
    }
    const invoke = `await client.${methodName(operation)}(${call.join(", ")})`;
    if (operation.wait !== undefined) {
      // wait: <Name>AndWaitAsync polls until the work is done.
      body.line("if (wait)").line("{").indent((branch) => {
        branch.line(`var finished = await client.${pascal(operation.name)}AndWaitAsync(${call.join(", ")});`);
        branch.line(`return ${encoder(ir, operation.returns as TypeNode, "finished")};`);
      });
      body.line("}");
    }
    const result = resultKind(operation);
    if (operation.events !== undefined) {
      // Server-sent events: every event the stream delivers, with its data as JSON.
      body.line("var events = new List<Json>();");
      body.line(`await foreach (var item in client.${methodName(operation)}(${call.join(", ")}))`).line("{").indent((loop) =>
        loop.line(`events.Add(Json.Object(("event", Json.Str(item.Event)), ("id", Json.Str(item.Id)), ("data", ${encoder(ir, operation.events as TypeNode, "item.Data")})));`),
      );
      body.line("}");
      body.line("return Json.Array(events);");
    } else if (result === undefined) body.line(`${invoke};`).line("return Json.Null;");
    else if (result === "text") body.line(`var text = ${invoke};`).line("return text == null ? Json.Null : Json.Str(text);");
    else if (result === "stream") body.line(`return Json.Str(System.Text.Encoding.UTF8.GetString(BodyStreams.ReadAll(${invoke})));`);
    else if (result !== "json") body.line(`return Json.Str(System.Text.Encoding.UTF8.GetString(${invoke}));`);
    else if (operation.returnsOptional === true) {
      // An optional result is null (or a nullable value) when the response had no content.
      const value = isValueType(operation.returns as TypeNode) ? "result.Value" : "result";
      body.line(`var result = ${invoke};`).line(`return result == null ? Json.Null : ${encoder(ir, operation.returns as TypeNode, value)};`);
    } else body.line(`var result = ${invoke};`).line(`return ${(operation.returnsNullable === true ? nullableEncoder : encoder)(ir, operation.returns as TypeNode, "result")};`);
  });
  writer.line("}");
}

const SERVER = `
/// <summary>A chunked request body (a stream body): hex size lines, each chunk followed by CRLF, until a size of 0.</summary>
private static byte[] ReadChunked(System.IO.Stream stream)
{
    string Line()
    {
        var text = new StringBuilder();
        for (var next = stream.ReadByte(); next >= 0 && next != 10; next = stream.ReadByte())
        {
            if (next != 13)
            {
                text.Append((char)next);
            }
        }

        return text.ToString();
    }

    var body = new System.IO.MemoryStream();
    for (var size = Convert.ToInt32(Line().Split(';')[0].Trim(), 16); size > 0; size = Convert.ToInt32(Line().Split(';')[0].Trim(), 16))
    {
        var chunk = new byte[size];
        var got = 0;
        while (got < size)
        {
            var n = stream.Read(chunk, got, size - got);
            if (n <= 0)
            {
                throw new System.IO.EndOfStreamException();
            }

            got += n;
        }

        body.Write(chunk, 0, size);
        Line();
    }

    Line();
    return body.ToArray();
}

/// <summary>Answers requests in order (the last answer repeats) and records every request.</summary>
private static (string Url, Func<IReadOnlyList<Json>> Received, Action Stop) Serve(Json answers)
{
    var listener = new TcpListener(IPAddress.Loopback, 0);
    listener.Start();
    var url = "http://127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port;
    var gate = new object();
    var received = new List<Json>();
    var stop = new CancellationTokenSource();
    _ = Task.Run(async () =>
    {
        while (!stop.IsCancellationRequested)
        {
            TcpClient client;
            try
            {
                client = await listener.AcceptTcpClientAsync(stop.Token);
            }
            catch (Exception)
            {
                return;
            }

            using (client)
            {
                var stream = client.GetStream();
                var head = new List<byte>();
                while (head.Count < 4 || head[head.Count - 4] != 13 || head[head.Count - 3] != 10 || head[head.Count - 2] != 13 || head[head.Count - 1] != 10)
                {
                    var next = stream.ReadByte();
                    if (next < 0)
                    {
                        break;
                    }

                    head.Add((byte)next);
                }

                var lines = Encoding.ASCII.GetString(head.ToArray()).Split("\\r\\n");
                var start = lines[0].Split(' ');
                var headers = new List<KeyValuePair<string, Json>>();
                var length = 0;
                var requestChunked = false;
                foreach (var line in lines.Skip(1).Where(line => line.Length > 0))
                {
                    var colon = line.IndexOf(':');
                    var name = line.Substring(0, colon).Trim().ToLowerInvariant();
                    var value = line.Substring(colon + 1).Trim();
                    if (name == "content-length")
                    {
                        length = int.Parse(value);
                    }

                    if (name == "transfer-encoding" && value.ToLowerInvariant().Contains("chunked"))
                    {
                        requestChunked = true;
                    }

                    headers.Add(new KeyValuePair<string, Json>(name, value));
                }

                var body = requestChunked ? ReadChunked(stream) : new byte[length];
                var read = 0;
                while (!requestChunked && read < length)
                {
                    read += await stream.ReadAsync(body, read, length - read);
                }

                lock (gate)
                {
                    received.Add(Json.Object(("method", start[0]), ("url", start.Length > 1 ? start[1] : ""), ("headers", Json.Object(headers)), ("body", Encoding.UTF8.GetString(body))));
                }

                Json respond;
                lock (gate)
                {
                    respond = answers.Items[Math.Min(received.Count - 1, answers.Items.Count - 1)];
                }

                var status = respond.Get("status")?.AsLong() ?? 200;
                var payload = respond.Get("text")?.AsString() ?? respond.Get("json")?.ToJsonString() ?? "";
                var bytes = Encoding.UTF8.GetBytes(payload);
                var delayMs = respond.Get("delayMs")?.AsLong() ?? 0;
                var chunked = respond.Get("chunked")?.AsBool() == true;
                var truncate = respond.Get("truncate")?.AsBool() == true;
                if (delayMs > 0)
                {
                    try
                    {
                        await Task.Delay((int)delayMs, stop.Token);
                    }
                    catch (OperationCanceledException)
                    {
                        return;
                    }
                }

                // truncate: announce 16 bytes more than are sent, then close the connection.
                var announced = bytes.Length + (truncate ? 16 : 0);
                var text = new StringBuilder("HTTP/1.1 " + status + " X\\r\\n" + (chunked ? "transfer-encoding: chunked" : "content-length: " + announced) + "\\r\\nconnection: close\\r\\n");
                if (respond.Get("json") != null)
                {
                    text.Append("content-type: application/json\\r\\n");
                }

                foreach (var extra in (respond.Get("headers") ?? Json.Object()).Fields)
                {
                    text.Append(extra.Key + ": " + extra.Value.AsString() + "\\r\\n");
                }

                text.Append("\\r\\n");
                var head2 = Encoding.ASCII.GetBytes(text.ToString());
                var content = bytes;
                if (chunked)
                {
                    // Two chunks and the terminating zero chunk.
                    var cut = bytes.Length / 2;
                    var parts = new List<byte>();
                    foreach (var piece in new[] { bytes.Take(cut).ToArray(), bytes.Skip(cut).ToArray() }.Where(chunk => chunk.Length > 0))
                    {
                        parts.AddRange(Encoding.ASCII.GetBytes(piece.Length.ToString("x") + "\\r\\n"));
                        parts.AddRange(piece);
                        parts.AddRange(Encoding.ASCII.GetBytes("\\r\\n"));
                    }

                    parts.AddRange(Encoding.ASCII.GetBytes("0\\r\\n\\r\\n"));
                    content = parts.ToArray();
                }

                var answer = head2.Concat(content).ToArray();
                try
                {
                    await stream.WriteAsync(answer, 0, answer.Length);
                }
                catch (IOException)
                {
                    // The client gave up (a timeout case): nothing more to say.
                }
            }
        }
    });
    return (url, () => { lock (gate) { return received.ToArray(); } }, () => { stop.Cancel(); listener.Stop(); });
}
`;

export function emitHarness(ir: Ir, namespace: string): string {
  const writer = csharp().line("// Generated by sdkloom for `sdkloom test`; not part of the SDK.").line("#pragma warning disable CS0618").line();
  ["System", "System.Collections.Generic", "System.IO", "System.Linq", "System.Net", "System.Net.Sockets", "System.Text", "System.Threading", "System.Threading.Tasks", namespace, `${namespace}.Runtime`].forEach((name) =>
    writer.line(`using ${name};`),
  );
  writer.line().line("namespace SdkloomHarness").line("{").indent((ns) => {
    ns.line("public static class Program").line("{").indent((body) => {
      SERVER.trim()
        .split("\n")
        .forEach((line) => body.line(line));
      body.line();
      body.line("private static T Arg<T>(Json args, string name, Func<Json, string, T> decode)").line("{").indent((fn) => {
        fn.line("try").line("{").indent((inner) => inner.line('return decode(args.Get(name) ?? Json.Null, "$.args." + name);')).line("}");
        fn.line("catch (DecodeException error)").line("{").indent((inner) => inner.line('throw new SdkException("HarnessError: " + error.Message);')).line("}");
      });
      body.line("}").line();

      body.line("private static Options Configure(Json config)").line("{").indent((fn) => {
        fn.line("var options = new Options();");
        configFields(ir).forEach((item) => {
          fn.line(`if (config.Get(${str(item.name)}) != null)`).line("{").indent((branch) => branch.line(`options.${pascal(item.name)} = Arg(config, ${str(item.name)}, ${decoder(ir, item.type, "config")});`)).line("}");
        });
        if (ir.apiVersions !== undefined) fn.line('options.ApiVersion = config.Get("apiVersion")?.AsString() ?? options.ApiVersion;');
        // The resilience settings of a case: retry (camelCase policy fields), maxRedirects and timeoutMs (default 5000).
        fn.line('var retry = config.Get("retry");');
        fn.line("if (retry != null)").line("{").indent((branch) => {
          branch.line("var policy = new RetryPolicy();");
          branch.line('policy.MaxRetries = (int)(retry.Get("maxRetries")?.AsLong() ?? policy.MaxRetries);');
          branch.line('policy.InitialDelayMs = retry.Get("initialDelayMs")?.AsLong() ?? policy.InitialDelayMs;');
          branch.line('policy.MaxDelayMs = retry.Get("maxDelayMs")?.AsLong() ?? policy.MaxDelayMs;');
          branch.line('policy.Jitter = retry.Get("jitter")?.AsBool() ?? policy.Jitter;');
          branch.line('policy.RetryNonIdempotent = retry.Get("retryNonIdempotent")?.AsBool() ?? policy.RetryNonIdempotent;');
          branch.line('policy.IdempotencyHeader = retry.Get("idempotencyHeader")?.AsString() ?? policy.IdempotencyHeader;');
          branch.line('policy.AutoIdempotencyKey = retry.Get("autoIdempotencyKey")?.AsBool() ?? policy.AutoIdempotencyKey;');
          branch.line("options.Retry = policy;");
        }).line("}");
        fn.line('options.MaxRedirects = (int)(config.Get("maxRedirects")?.AsLong() ?? options.MaxRedirects);');
        fn.line('options.TimeoutMs = config.Get("timeoutMs")?.AsLong() ?? 5000;');
        fn.line("return options;");
      });
      body.line("}").line();

      body.line("private static async Task<Json> Invoke(Client client, string op, Json args, bool all, bool wait)").line("{").indent((fn) => {
        fn.line("switch (op)").line("{").indent((arms) => {
          ir.operations.forEach((operation) => emitCall(arms, ir, operation));
          arms.line("default:").indent((arm) => arm.line('throw new SdkException("UnknownOperation: " + op);'));
        });
        fn.line("}");
      });
      body.line("}").line();

      body.line("private static Json RoundTrip(string name, Json value)").line("{").indent((fn) => {
        fn.line("switch (name)").line("{").indent((arms) => {
          ir.types.forEach((named) => {
            if (named.type.kind === "object") arms.line(`case ${str(named.name)}:`).indent((arm) => arm.line(`return ${namespace}.${typeName(named.name)}.FromJson(value, "$").ToJson();`));
            if (named.type.kind === "oneOf") arms.line(`case ${str(named.name)}:`).indent((arm) => arm.line(`return ${namespace}.${typeName(named.name)}.FromJson(value, "$").ToJson();`));
            if (named.type.kind === "union") arms.line(`case ${str(named.name)}:`).indent((arm) => arm.line(`return ${namespace}.${typeName(named.name)}.ToJson(${namespace}.${typeName(named.name)}.FromJson(value, "$"));`));
          });
          arms.line("default:").indent((arm) => arm.line('throw new SdkException("MissingDecoder: " + name);'));
        });
        fn.line("}");
      });
      body.line("}").line();

      // A webhook case: verify and read the body with the SDK's <Name>Webhooks.Verify<Hook>.
      body.line("private static Json Webhook(Json hook)").line("{").indent((fn) => {
        fn.line("var headers = new List<KeyValuePair<string, string>>();");
        fn.line('foreach (var entry in (hook.Get("headers") ?? Json.Object()).Fields)').line("{").indent((loop) => loop.line('headers.Add(new KeyValuePair<string, string>(entry.Key, entry.Value.AsString() ?? ""));')).line("}");
        fn.line('var body = System.Text.Encoding.UTF8.GetBytes(hook.Get("body")?.AsString() ?? "");');
        // The secret is one string, or a list of them (rotation).
        fn.line('var secretValue = hook.Get("secret");');
        fn.line("var secret = new List<string>();");
        fn.line("if (secretValue != null && secretValue.AsString() == null)").line("{").indent((loop) => loop.line('foreach (var item in secretValue.Items)').line("{").indent((inner) => inner.line('secret.Add(item.AsString() ?? "");')).line("}")).line("}");
        fn.line("else").line("{").indent((single) => single.line('secret.Add(secretValue?.AsString() ?? "");')).line("}");
        fn.line('var now = hook.Get("now")?.AsLong() ?? 0;');
        fn.line('switch (hook.Get("name")?.AsString())').line("{").indent((arms) => {
          (ir.webhooks ?? []).forEach((hook) => arms.line(`case ${str(hook.name)}:`).indent((arm) => arm.line(`return ${encoder(ir, hook.payload, `${webhooksClass(ir)}.${webhookMethod(hook.name)}(body, headers, secret, now)`)};`)));
          arms.line("default:").indent((arm) => arm.line('throw new SdkException("UnknownWebhook: " + hook.Get("name")?.AsString());'));
        });
        fn.line("}");
      });
      body.line("}").line();

      // A logic case: call <Name>Logic.<Name> with its inputs, read from JSON.
      body.line("private static Json Logic(Json call)").line("{").indent((fn) => {
        fn.line('var args = call.Get("args") ?? Json.Object();');
        const read: Readonly<Record<string, (name: string) => string>> = {
          int: (name) => `args.Get(${str(name)})?.AsLong() ?? 0`,
          number: (name) => `args.Get(${str(name)})?.AsDouble() ?? 0`,
          bool: (name) => `args.Get(${str(name)})?.AsBool() ?? false`,
          string: (name) => `args.Get(${str(name)})?.AsString() ?? ""`,
        };
        const wrap: Readonly<Record<string, string>> = { int: "Json.Int", number: "Json.Float", bool: "Json.Bool", string: "Json.Str" };
        fn.line('switch (call.Get("name")?.AsString())').line("{").indent((arms) => {
          (ir.logic ?? []).forEach((logic) => {
            const args = logic.input.map((field) => (read[field.type.kind === "primitive" ? field.type.name : "string"] ?? read["string"] ?? String)(field.name));
            const result = logic.returns.kind === "primitive" ? logic.returns.name : "string";
            arms.line(`case ${str(logic.name)}:`).indent((arm) => arm.line(`return ${wrap[result] ?? "Json.Str"}(${logicClass(ir)}.${pascal(logic.name)}(${args.join(", ")}));`));
          });
          arms.line("default:").indent((arm) => arm.line('throw new SdkException("UnknownLogic: " + call.Get("name")?.AsString());'));
        });
        fn.line("}");
      });
      body.line("}").line();

      body.line("private static Json Failure(Exception error)").line("{").indent((fn) => {
        fn.line('var name = error.Message.StartsWith("HarnessError", StringComparison.Ordinal) ? "HarnessError" : error is SdkException known ? known.Name : error.GetType().Name;');
        fn.line('return Json.Object(("ok", false), ("error", name), ("message", error.Message));');
      });
      body.line("}").line();

      body.line("private static async Task<Json> Scenario(Json plan)").line("{").indent((fn) => {
        fn.line('var hook = plan.Get("webhook");');
        fn.line("if (hook != null)").line("{").indent((branch) => {
          branch.line("Json result;");
          branch.line("try").line("{").indent((inner) => inner.line('result = Json.Object(("ok", true), ("value", Webhook(hook)));')).line("}");
          branch.line("catch (Exception error)").line("{").indent((inner) => inner.line("result = Failure(error);")).line("}");
          branch.line('return Json.Object(("id", plan.Get("id") ?? Json.Null), ("outcome", result));');
        });
        fn.line("}");
        // A logic function fails only by throwing: reported as Error, as in every language.
        fn.line('var logic = plan.Get("logic");');
        fn.line("if (logic != null)").line("{").indent((branch) => {
          branch.line("Json result;");
          branch.line("try").line("{").indent((inner) => inner.line('result = Json.Object(("ok", true), ("value", Logic(logic)));')).line("}");
          branch.line("catch (Exception error)").line("{").indent((inner) => inner.line('result = Json.Object(("ok", false), ("error", Json.Str("Error")), ("message", Json.Str(error.Message)));')).line("}");
          branch.line('return Json.Object(("id", plan.Get("id") ?? Json.Null), ("outcome", result));');
        });
        fn.line("}");
        fn.line('var (url, received, stop) = Serve(plan.Get("answers") ?? Json.Array(Json.Object()));');
        fn.line("Json outcome;");
        fn.line("try").line("{").indent((inner) => {
          inner.line('var options = Configure(plan.Get("config") ?? Json.Object());');
          inner.line("options.BaseUrl = url;");
          inner.line("using var client = new Client(options);");
          inner.line('var value = await Invoke(client, plan.Get("op")?.AsString() ?? "", plan.Get("args") ?? Json.Object(), plan.Get("all")?.AsBool() == true, plan.Get("wait")?.AsBool() == true);');
          inner.line('outcome = Json.Object(("ok", true), ("value", value));');
        });
        fn.line("}").line("catch (Exception error)").line("{").indent((inner) => inner.line("outcome = Failure(error);")).line("}");
        fn.line("stop();");
        fn.line('var observation = Json.Object(("id", plan.Get("id") ?? Json.Null), ("outcome", outcome));');
        fn.line("var seen = received();");
        fn.line('return seen.Count == 0 ? observation : observation.With("received", seen[0]).With("requests", Json.Array(seen));');
      });
      body.line("}").line();

      body.line("public static async Task Main()").line("{").indent((fn) => {
        fn.line("var plan = Json.Parse(Console.In.ReadToEnd());");
        fn.line('var roundtrip = plan.Get("mode")?.AsString() == "roundtrip";');
        fn.line("var results = new List<Json>();");
        fn.line('foreach (var item in (plan.Get("cases") ?? Json.Array()).Items)').line("{").indent((loop) => {
          loop.line("if (roundtrip)").line("{").indent((branch) => {
            branch.line("Json outcome;");
            branch.line("try").line("{").indent((inner) => inner.line('outcome = Json.Object(("ok", true), ("value", RoundTrip(item.Get("type")?.AsString() ?? "", item.Get("value") ?? Json.Null)));')).line("}");
            branch.line("catch (Exception error)").line("{").indent((inner) => inner.line("outcome = Failure(error);")).line("}");
            branch.line('results.Add(Json.Object(("id", item.Get("id") ?? Json.Null), ("outcome", outcome)));');
          });
          loop.line("}").line("else").line("{").indent((branch) => branch.line("results.Add(await Scenario(item));")).line("}");
        });
        fn.line("}");
        fn.line("Console.Out.Write(Json.Array(results).ToJsonString());");
      });
      body.line("}");
    });
    ns.line("}");
  });
  writer.line("}");
  return writer.toString();
}
