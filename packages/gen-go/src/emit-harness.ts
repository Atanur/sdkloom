// The program `sdkloom test` runs against a generated Go SDK: it reads a plan on stdin and prints observations.
// Scenarios: a local server answers as the scenario says and the program calls the operation with the scenario's
// arguments. Round-trips: every schema sample is decoded and encoded again. Generated per SDK, because Go code needs
// the SDK's types at compile time.

import type { CodeWriter } from "@sdkloom/codegen";
import { pagedItems, type Ir, type Operation, type TypeNode } from "@sdkloom/ir";
import { configFields, kindOf, paramsType, resultKind, signature } from "./emit-client.ts";
import { decoder, encode, encodeField, exported, go, local, RUNTIME, runtimeImport, str } from "./names.ts";
import { webhookFunction } from "./emit-webhooks.ts";

/** The item type of a paginated operation, or undefined. */
function itemsType(ir: Ir, operation: Operation): TypeNode | undefined {
  return operation.paginate === undefined ? undefined : pagedItems(ir, operation).item;
}

function emitCall(writer: CodeWriter, ir: Ir, operation: Operation, pkg: string): void {
  const prefix = `${pkg}.`;
  writer.line(`case ${str(operation.name)}:`).indent((body) => {
    operation.params
      .filter((param) => param.in === "path")
      .forEach((param) => body.line(`${local(param.name)} := arg(${decoder(ir, param.type, "args", prefix)}, args[${str(param.name)}], ${str(param.name)})`));
    const kind = kindOf(operation.body);
    if (kind === "json") body.line(`body := arg(${decoder(ir, operation.body as TypeNode, "args", prefix)}, args["body"], "body")`);
    if (kind === "bytes") body.line(`body := []byte(${RUNTIME}.ToStr(args["body"]))`);
    if (kind === "stream") body.line(`body := strings.NewReader(${RUNTIME}.ToStr(args["body"]))`);
    if (kind === "multipart") {
      // A multipart body is described as parts; files are sent as UTF-8 bytes.
      body.line(`body := ${RUNTIME}.MultipartForm{}`);
      body.line('for _, item := range args["body"].(map[string]any)["parts"].([]any) {').indent((loop) => {
        loop.line("part := item.(map[string]any)");
        loop.line(`name, value := ${RUNTIME}.ToStr(part["name"]), ${RUNTIME}.ToStr(part["value"])`);
        loop.line('if filename, ok := part["filename"].(string); ok {').indent((branch) => {
          branch.line('contentType, _ := part["contentType"].(string)');
          branch.line("body = body.File(name, filename, contentType, []byte(value))");
        });
        loop.line("} else {").indent((branch) => branch.line("body = body.Field(name, value)")).line("}");
      });
      body.line("}");
    }
    const named = operation.params.filter((param) => param.in !== "path");
    if (named.length > 0) {
      body.line(`params := ${prefix}${paramsType(operation)}{}`);
      named.forEach((param) => {
        const read = `arg(${decoder(ir, param.type, "args", prefix)}, value, ${str(param.name)})`;
        body.line(`if value, ok := args[${str(param.name)}]; ok {`).indent((branch) => branch.line(`params.${exported(param.name)} = ${param.optional ? `${RUNTIME}.Some(${read})` : read}`)).line("}");
      });
    }
    const args = signature(operation).call.replace(", opts...", "");
    const call = `client.${exported(operation.name)}(${args})`;
    const items = itemsType(ir, operation);
    if (items !== undefined) {
      // all: the operation's iterator over every page.
      body.line("if all {").indent((branch) => {
        branch.line(`items, err := client.${exported(operation.name)}All(${args}).All()`);
        branch.line("if err != nil {").indent((inner) => inner.line("return nil, err")).line("}");
        branch.line("encoded := make([]any, 0, len(items))");
        branch.line("for _, item := range items {").indent((loop) => loop.line(`encoded = append(encoded, ${encode(ir, items, "item", prefix)})`)).line("}");
        branch.line("return encoded, nil");
      });
      body.line("}");
    }
    const result = resultKind(operation);
    if (operation.wait !== undefined) {
      // wait: <Name>AndWait polls until the work is done.
      body.line("if wait {").indent((branch) => {
        branch.line(`result, err := client.${exported(operation.name)}AndWait(${args})`);
        branch.line("if err != nil {").indent((inner) => inner.line("return nil, err")).line("}");
        branch.line(`return ${encode(ir, operation.returns as TypeNode, "result", prefix)}, nil`);
      });
      body.line("}");
    }
    if (operation.events !== undefined) {
      // Server-sent events: every event the stream delivers, with its data as JSON.
      body.line(`events := ${call}`);
      body.line("defer events.Close()");
      body.line("found := []any{}");
      body.line("for events.Next() {").indent((loop) => {
        loop.line("event := events.Event()");
        loop.line(`found = append(found, map[string]any{"event": event.Event, "id": event.ID, "data": ${encode(ir, operation.events as TypeNode, "event.Data", prefix)}})`);
      });
      body.line("}");
      body.line("return found, events.Err()");
    } else if (result === undefined) {
      body.line(`return nil, ${call}`);
    } else {
      body.line(`result, err := ${call}`);
      body.line("if err != nil {").indent((branch) => branch.line("return nil, err")).line("}");
      // An optional result is an Opt: unset means no result.
      const optional = operation.returnsOptional === true;
      if (optional) body.line("if !result.Set {").indent((branch) => branch.line("return nil, nil")).line("}");
      const value = optional ? "result.Value" : "result";
      if (result === "bytes") body.line(`return string(${value}), nil`);
      else if (result === "stream") body.line(`data, err := io.ReadAll(${value})`).line("return string(data), err");
      else if (result === "text") body.line(`return ${value}, nil`);
      else body.line(`return ${optional ? encode(ir, operation.returns as TypeNode, value, prefix) : encodeField(ir, { type: operation.returns as TypeNode, nullable: operation.returnsNullable === true }, value, prefix)}, nil`);
    }
  });
}

function emitRoundTrip(writer: CodeWriter, ir: Ir, pkg: string): void {
  writer.line("func roundTrip(name string, value any) (any, error) {").indent((fn) => {
    fn.line("switch name {");
    ir.types.forEach((named) => {
      if (named.type.kind !== "object" && named.type.kind !== "union" && named.type.kind !== "oneOf") return;
      const name = exported(named.name);
      fn.line(`case ${str(named.name)}:`).indent((branch) => {
        branch.line(`decoded, err := ${pkg}.Decode${name}(value, "$")`);
        branch.line("if err != nil {").indent((inner) => inner.line("return nil, err")).line("}");
        branch.line(named.type.kind !== "object" ? `return ${pkg}.Encode${name}(decoded), nil` : "return decoded, nil");
      });
    });
    fn.line("}");
    fn.line('return nil, fmt.Errorf("MissingDecoder: %s", name)');
  });
  writer.line("}").line();
}

/** A logic case: call the SDK's logic function with its inputs, converted from JSON. */
function emitLogicCall(writer: CodeWriter, ir: Ir, pkg: string): void {
  const convert: Readonly<Record<string, string>> = { int: "ToInt64", number: "ToFloat64", string: "ToStr", bool: "ToBool" };
  writer.line("func logic(call map[string]any) (any, error) {").indent((fn) => {
    fn.line('args, _ := call["args"].(map[string]any)');
    fn.line("_ = args");
    fn.line('switch call["name"] {');
    (ir.logic ?? []).forEach((logic) => {
      const args = logic.input.map((field) => `${RUNTIME}.${convert[field.type.kind === "primitive" ? field.type.name : "string"] ?? "ToStr"}(args[${str(field.name)}])`);
      fn.line(`case ${str(logic.name)}:`).indent((branch) => branch.line(`return ${pkg}.${exported(logic.name)}(${args.join(", ")})`));
    });
    fn.line("}");
    fn.line('return nil, harnessError{fmt.Sprint("UnknownLogic: ", call["name"])}');
  });
  writer.line("}").line();
}

/** A webhook case: verify and read the body with the SDK's Verify<Name>WebhookAt. */
function emitWebhook(writer: CodeWriter, ir: Ir, pkg: string): void {
  writer.line("func webhook(hook map[string]any) (any, error) {").indent((fn) => {
    fn.line("headers := http.Header{}");
    fn.line('for name, value := range hook["headers"].(map[string]any) {').indent((loop) => loop.line(`headers.Set(name, ${RUNTIME}.ToStr(value))`)).line("}");
    fn.line(`body, now := []byte(${RUNTIME}.ToStr(hook["body"])), ${RUNTIME}.ToInt64(hook["now"])`);
    // The secret is one string, or a list of them (rotation): the first, then the previous ones.
    fn.line("secrets := []string{}");
    fn.line('if list, ok := hook["secret"].([]any); ok {').indent((branch) => branch.line(`for _, item := range list {`).indent((loop) => loop.line(`secrets = append(secrets, ${RUNTIME}.ToStr(item))`)).line("}")).line("} else {").indent((branch) => branch.line(`secrets = append(secrets, ${RUNTIME}.ToStr(hook["secret"]))`)).line("}");
    fn.line("_, _, _ = body, secrets, now");
    fn.line('switch hook["name"] {');
    (ir.webhooks ?? []).forEach((hook) => {
      fn.line(`case ${str(hook.name)}:`).indent((branch) => {
        branch.line(`decoded, err := ${pkg}.${webhookFunction(hook.name)}At(body, headers, secrets[0], now, secrets[1:]...)`);
        branch.line("if err != nil {").indent((inner) => inner.line("return nil, err")).line("}");
        branch.line(`return ${encode(ir, hook.payload, "decoded", `${pkg}.`)}, nil`);
      });
    });
    fn.line("}");
    fn.line('return nil, harnessError{fmt.Sprint("UnknownWebhook: ", hook["name"])}');
  });
  writer.line("}").line();
}

export function emitHarness(ir: Ir, module: string, pkg: string): string {
  const prefix = `${pkg}.`;
  const writer = go().line("// Generated by sdkloom for `sdkloom test`; not part of the SDK.").line("package main").line().line("import (");
  writer.indent((block) =>
    ["context", "encoding/json", "errors", "fmt", "io", "net/http", "net/http/httptest", "os", "strings", "sync", "time", module, runtimeImport(module)].forEach((path) =>
      block.line(path === module ? `${pkg} ${str(path)}` : str(path)),
    ),
  );
  writer.line(")").line();
  writer.line("var (").indent((block) => block.line("_ = io.ReadAll").line("_ = strings.NewReader").line("_ = context.Background").line("_ = time.Now")).line(")").line();

  writer.line("type harnessError struct{ message string }").line();
  writer.line("func (e harnessError) Error() string { return e.message }").line();
  writer.line(`func arg[T any](decode ${RUNTIME}.Decoder[T], value any, name string) T {`).indent((fn) => {
    fn.line(`decoded, err := decode(value, "$.args."+name)`);
    fn.line("if err != nil {").indent((branch) => branch.line("panic(harnessError{err.Error()})")).line("}");
    fn.line("return decoded");
  });
  writer.line("}").line();

  writer.line(`func options(config map[string]any) ${prefix}Options {`).indent((fn) => {
    fn.line(`result := ${prefix}Options{}`);
    configFields(ir).forEach((item) => {
      const decoded = `arg(${decoder(ir, item.type, "config", prefix)}, value, ${str(item.name)})`;
      const read = item.credential === true ? `${RUNTIME}.StaticCredential(${decoded})` : decoded;
      fn.line(`if value, ok := config[${str(item.name)}]; ok {`).indent((branch) => branch.line(`result.${exported(item.name)} = ${item.optional ? `${RUNTIME}.Some(${read})` : read}`)).line("}");
    });
    if (ir.apiVersions !== undefined) fn.line('if value, ok := config["apiVersion"].(string); ok {').indent((branch) => branch.line("result.APIVersion = value")).line("}");
    // Resilience settings of the shared cases: the retry policy (camelCase fields), maxRedirects and timeoutMs (default 5000).
    fn.line('if value, ok := config["retry"].(map[string]any); ok {').indent((branch) => branch.line("result.Retry = retryPolicy(value)")).line("}");
    fn.line('if value, ok := config["maxRedirects"]; ok {').indent((branch) => branch.line(`result.MaxRedirects = ${RUNTIME}.Some(int(${RUNTIME}.ToInt64(value)))`)).line("}");
    fn.line(`result.TimeoutMs = ${RUNTIME}.Some[int64](5000)`);
    fn.line('if value, ok := config["timeoutMs"]; ok {').indent((branch) => branch.line(`result.TimeoutMs = ${RUNTIME}.Some(${RUNTIME}.ToInt64(value))`)).line("}");
    fn.line("return result");
  });
  writer.line("}").line();

  writer.line(`func retryPolicy(config map[string]any) ${RUNTIME}.RetryPolicy {`).indent((fn) => {
    fn.line(`policy := ${RUNTIME}.RetryPolicy{}`);
    fn.line('if value, ok := config["maxRetries"]; ok {').indent((branch) => branch.line(`policy.MaxRetries = int(${RUNTIME}.ToInt64(value))`)).line("}");
    fn.line('if value, ok := config["initialDelayMs"]; ok {').indent((branch) => branch.line(`policy.InitialDelayMs = ${RUNTIME}.Some(${RUNTIME}.ToInt64(value))`)).line("}");
    fn.line('if value, ok := config["maxDelayMs"]; ok {').indent((branch) => branch.line(`policy.MaxDelayMs = ${RUNTIME}.Some(${RUNTIME}.ToInt64(value))`)).line("}");
    fn.line('if value, ok := config["jitter"]; ok {').indent((branch) => branch.line(`policy.Jitter = ${RUNTIME}.Some(${RUNTIME}.ToBool(value))`)).line("}");
    fn.line('if value, ok := config["retryNonIdempotent"]; ok {').indent((branch) => branch.line(`policy.RetryNonIdempotent = ${RUNTIME}.ToBool(value)`)).line("}");
    fn.line('if value, ok := config["idempotencyHeader"]; ok {').indent((branch) => branch.line(`policy.IdempotencyHeader = ${RUNTIME}.ToStr(value)`)).line("}");
    fn.line('if value, ok := config["autoIdempotencyKey"]; ok {').indent((branch) => branch.line(`policy.AutoIdempotencyKey = ${RUNTIME}.ToBool(value)`)).line("}");
    fn.line("return policy");
  });
  writer.line("}").line();

  writer.line(`func call(ctx context.Context, client *${prefix}Client, op string, args map[string]any, all bool, wait bool) (value any, err error) {`).indent((fn) => {
    fn.line("defer func() {").indent((inner) => inner.line("if recovered := recover(); recovered != nil {").indent((branch) => branch.line('err = harnessError{fmt.Sprint(recovered)}')).line("}")).line("}()");
    fn.line("switch op {");
    ir.operations.forEach((operation) => emitCall(fn, ir, operation, pkg));
    fn.line("}");
    fn.line('return nil, harnessError{"UnknownOperation: " + op}');
  });
  writer.line("}").line();

  emitRoundTrip(writer, ir, pkg);
  emitWebhook(writer, ir, pkg);
  emitLogicCall(writer, ir, pkg);

  writer.line("func errorName(err error) string {").indent((fn) => {
    fn.line(`var api *${RUNTIME}.APIError`);
    fn.line("if errors.As(err, &api) {").indent((branch) => branch.line("return api.Name")).line("}");
    fn.line(`var transport *${RUNTIME}.TransportError`);
    fn.line("if errors.As(err, &transport) {").indent((branch) => branch.line('return "TransportError"')).line("}");
    fn.line(`var decode *${RUNTIME}.DecodeError`);
    fn.line("if errors.As(err, &decode) {").indent((branch) => branch.line('return "DecodeError"')).line("}");
    fn.line(`var waitTimeout *${RUNTIME}.WaitTimeoutError`);
    fn.line("if errors.As(err, &waitTimeout) {").indent((branch) => branch.line('return "WaitTimeoutError"')).line("}");
    fn.line(`var signature *${RUNTIME}.WebhookSignatureError`);
    fn.line("if errors.As(err, &signature) {").indent((branch) => branch.line('return "WebhookSignatureError"')).line("}");
    fn.line(`var argument *${RUNTIME}.ArgumentError`);
    fn.line("if errors.As(err, &argument) {").indent((branch) => branch.line('return "ArgumentError"')).line("}");
    fn.line("var harness harnessError");
    fn.line("if errors.As(err, &harness) {").indent((branch) => branch.line('return "HarnessError"')).line("}");
    fn.line('return "Error"');
  });
  writer.line("}").line();

  writer.line("func outcome(value any, err error) map[string]any {").indent((fn) => {
    fn.line("if err != nil {").indent((branch) => branch.line('return map[string]any{"ok": false, "error": errorName(err), "message": err.Error()}')).line("}");
    fn.line('return map[string]any{"ok": true, "value": value}');
  });
  writer.line("}").line();

  writer.line("func scenario(plan map[string]any) map[string]any {").indent((fn) => {
    fn.line('if hook, ok := plan["webhook"].(map[string]any); ok {').indent((branch) => branch.line('return map[string]any{"id": plan["id"], "outcome": outcome(webhook(hook))}')).line("}");
    // A logic function fails only by throwing: reported as Error, as in every language.
    fn.line('if call, ok := plan["logic"].(map[string]any); ok {').indent((branch) => {
      branch.line("value, err := logic(call)");
      branch.line("if err != nil {").indent((inner) => inner.line('return map[string]any{"id": plan["id"], "outcome": map[string]any{"ok": false, "error": "Error", "message": err.Error()}}')).line("}");
      branch.line('return map[string]any{"id": plan["id"], "outcome": outcome(value, nil)}');
    }).line("}");
    // Answers in order, the last one repeats; every request is recorded.
    fn.line('answers := plan["answers"].([]any)');
    fn.line("var requests []any");
    fn.line("var mutex sync.Mutex");
    fn.line("server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {").indent((handler) => {
      handler.line("body, _ := io.ReadAll(r.Body)");
      handler.line("headers := map[string]any{}");
      handler.line("for name, values := range r.Header {").indent((loop) => loop.line("headers[strings.ToLower(name)] = strings.Join(values, \", \")")).line("}");
      handler.line("mutex.Lock()");
      handler.line("index := len(requests)");
      handler.line("if index > len(answers)-1 {").indent((branch) => branch.line("index = len(answers) - 1")).line("}");
      handler.line("respond := answers[index].(map[string]any)");
      handler.line('requests = append(requests, map[string]any{"method": r.Method, "url": r.RequestURI, "headers": headers, "body": string(body)})');
      handler.line("mutex.Unlock()");
      handler.line(`if extra, ok := respond["headers"].(map[string]any); ok {`).indent((branch) =>
        branch.line("for name, value := range extra {").indent((loop) => loop.line(`w.Header().Set(name, ${RUNTIME}.ToStr(value))`)).line("}"),
      );
      handler.line("}");
      handler.line(`payload, hasJSON := respond["json"]`);
      handler.line("if hasJSON {").indent((branch) => branch.line('w.Header().Set("content-type", "application/json")')).line("}");
      // The body: JSON as the SDK encodes it, or the text.
      handler.line("var answer []byte");
      handler.line("if hasJSON {").indent((branch) => branch.line(`answer, _ = ${RUNTIME}.EncodeJSON(payload)`)).line("}");
      handler.line(`if text, ok := respond["text"].(string); ok {`).indent((branch) => branch.line("answer = append(answer, []byte(text)...)")).line("}");
      // delayMs: wait before answering (the wait ends when the client goes away).
      handler.line('if delay, ok := respond["delayMs"]; ok {').indent((branch) => {
        branch.line(`wait := time.NewTimer(time.Duration(${RUNTIME}.ToInt64(delay)) * time.Millisecond)`);
        branch.line("defer wait.Stop()");
        branch.line("select {");
        branch.line("case <-wait.C:");
        branch.line("case <-r.Context().Done():").indent((inner) => inner.line("return"));
        branch.line("}");
      }).line("}");
      handler.line(`status := int(${RUNTIME}.ToInt64(respond["status"]))`);
      // A cut-off body: announce 16 bytes more than are sent, then close the connection.
      handler.line('if cutOff, _ := respond["truncate"].(bool); cutOff {').indent((branch) => {
        branch.line("connection, buffer, err := w.(http.Hijacker).Hijack()");
        branch.line("if err != nil {").indent((inner) => inner.line("return")).line("}");
        branch.line("defer connection.Close()");
        branch.line('fmt.Fprintf(buffer, "HTTP/1.1 %d %s\\r\\n", status, http.StatusText(status))');
        branch.line("for name, values := range w.Header() {").indent((loop) => loop.line('fmt.Fprintf(buffer, "%s: %s\\r\\n", name, strings.Join(values, ", "))')).line("}");
        branch.line('fmt.Fprintf(buffer, "Content-Length: %d\\r\\nConnection: close\\r\\n\\r\\n", len(answer)+16)');
        branch.line("_, _ = buffer.Write(answer)");
        branch.line("_ = buffer.Flush()");
        branch.line("return");
      }).line("}");
      // chunked: flush after every part, so there is no Content-Length and the body goes out chunk by chunk.
      handler.line('if chunked, _ := respond["chunked"].(bool); chunked {').indent((branch) => {
        branch.line("w.WriteHeader(status)");
        branch.line("flusher, _ := w.(http.Flusher)");
        branch.line("for start := 0; start < len(answer); start += 4 {").indent((loop) => {
          loop.line("end := start + 4");
          loop.line("if end > len(answer) {").indent((inner) => inner.line("end = len(answer)")).line("}");
          loop.line("_, _ = w.Write(answer[start:end])");
          loop.line("if flusher != nil {").indent((inner) => inner.line("flusher.Flush()")).line("}");
        }).line("}");
        branch.line("return");
      }).line("}");
      handler.line("w.WriteHeader(status)");
      handler.line("_, _ = w.Write(answer)");
    });
    fn.line("}))");
    fn.line("defer server.Close()");
    fn.line('config, _ := plan["config"].(map[string]any)');
    fn.line("settings := options(config)");
    fn.line("settings.BaseURL = server.URL");
    fn.line(`client, err := ${prefix}NewClient(settings)`);
    fn.line("var result map[string]any");
    fn.line("if err != nil {").indent((branch) => branch.line("result = outcome(nil, err)")).line("} else {").indent((branch) => {
      branch.line("defer client.Close()");
      branch.line('args, _ := plan["args"].(map[string]any)');
      branch.line('all, _ := plan["all"].(bool)');
      branch.line('wait, _ := plan["wait"].(bool)');
      branch.line('result = outcome(call(context.Background(), client, plan["op"].(string), args, all, wait))');
    });
    fn.line("}");
    fn.line('observation := map[string]any{"id": plan["id"], "outcome": result}');
    fn.line("mutex.Lock()");
    fn.line("defer mutex.Unlock()");
    fn.line("if len(requests) > 0 {").indent((branch) => branch.line('observation["received"] = requests[0]').line('observation["requests"] = requests')).line("}");
    fn.line("return observation");
  });
  writer.line("}").line();

  writer.line("func main() {").indent((fn) => {
    fn.line("decoder := json.NewDecoder(os.Stdin)");
    fn.line("decoder.UseNumber()");
    fn.line("var plan map[string]any");
    fn.line("if err := decoder.Decode(&plan); err != nil {").indent((branch) => branch.line("panic(err)")).line("}");
    fn.line("results := []any{}");
    fn.line('for _, item := range plan["cases"].([]any) {').indent((loop) => {
      loop.line("entry := item.(map[string]any)");
      loop.line('if plan["mode"] == "roundtrip" {').indent((branch) => branch.line('results = append(results, map[string]any{"id": entry["id"], "outcome": outcome(roundTrip(entry["type"].(string), entry["value"]))})')).line("} else {").indent((branch) => branch.line("results = append(results, scenario(entry))"));
      loop.line("}");
    });
    fn.line("}");
    fn.line(`encoded, err := ${RUNTIME}.EncodeJSON(results)`);
    fn.line("if err != nil {").indent((branch) => branch.line("panic(err)")).line("}");
    fn.line("_, _ = os.Stdout.Write(encoded)");
  });
  writer.line("}");
  return writer.toString();
}
