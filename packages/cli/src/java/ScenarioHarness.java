// Runs sdkloom scenarios against a generated Java SDK. JDK only; the SDK is reached through reflection.
//
// Reads a plan as JSON on stdin and prints one observation per scenario as JSON on stdout:
// what the local server received and what the client call returned or threw.

import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.math.BigDecimal;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public final class ScenarioHarness {

    /** InputStream.readAllBytes needs Java 9; the harness also runs Java 8 variants. */
    private static byte[] readAll(java.io.InputStream stream) throws java.io.IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        for (int read = stream.read(chunk); read != -1; read = stream.read(chunk)) {
            out.write(chunk, 0, read);
        }
        return out.toByteArray();
    }
    private ScenarioHarness() {
    }

    public static void main(String[] args) throws Exception {
        Class<?> json = Class.forName(args[0]);
        Map<String, Object> plan = asMap(call(json, "parse", new String(readAll(System.in), StandardCharsets.UTF_8)));
        List<Object> observations = new ArrayList<>();
        for (Object scenario : (List<?>) plan.get("scenarios")) {
            observations.add(observe(json, plan, asMap(scenario)));
        }
        System.out.print(call(json, "write", observations));
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> asMap(Object value) {
        return (Map<String, Object>) value;
    }

    private static Object call(Class<?> type, String name, Object argument) throws Exception {
        for (Method method : type.getMethods()) {
            if (method.getName().equals(name) && method.getParameterCount() == 1) {
                return method.invoke(null, argument);
            }
        }
        throw new NoSuchMethodException(type.getName() + "." + name);
    }

    /** A webhook case: verify and read the body with the SDK's <Name>Webhooks.verify<Hook>. */
    private static Object webhook(Map<String, Object> scenario) {
        Map<String, Object> hook = asMap(scenario.get("webhook"));
        Map<String, Object> outcome = new LinkedHashMap<>();
        try {
            Map<String, String> headers = new LinkedHashMap<>();
            asMap(hook.get("headers")).forEach((name, value) -> headers.put(name, String.valueOf(value)));
            // The secret is one string, or a list of them (rotation).
            Object secret = hook.get("secret");
            if (secret instanceof List) {
                List<String> secrets = new ArrayList<>();
                ((List<?>) secret).forEach((item) -> secrets.add(String.valueOf(item)));
                secret = secrets;
            }
            Method verify = Class.forName((String) hook.get("class")).getMethod((String) hook.get("verify"), byte[].class, Map.class, secret instanceof List ? List.class : String.class, long.class);
            Object value = verify.invoke(null, String.valueOf(hook.get("body")).getBytes(StandardCharsets.UTF_8), headers, secret, ((BigDecimal) hook.get("now")).longValueExact());
            outcome.put("ok", true);
            outcome.put("value", value);
        } catch (Exception error) {
            Throwable cause = error instanceof InvocationTargetException ? error.getCause() : error;
            outcome.put("ok", false);
            outcome.put("error", errorName(cause));
            outcome.put("message", String.valueOf(cause.getMessage()));
        }
        Map<String, Object> observation = new LinkedHashMap<>();
        observation.put("id", scenario.get("id"));
        observation.put("outcome", outcome);
        return observation;
    }

    /** A logic case: call <Name>Logic.<name>; any failure is reported as Error, as in every language. */
    private static Object logic(Map<String, Object> scenario) {
        Map<String, Object> logic = asMap(scenario.get("logic"));
        Map<String, Object> outcome = new LinkedHashMap<>();
        try {
            Method method = null;
            for (Method candidate : Class.forName((String) logic.get("class")).getMethods()) {
                if (candidate.getName().equals(logic.get("method"))) method = candidate;
            }
            if (method == null) throw new NoSuchMethodException(String.valueOf(logic.get("method")));
            List<?> given = (List<?>) logic.get("args");
            Class<?>[] types = method.getParameterTypes();
            Object[] args = new Object[types.length];
            for (int index = 0; index < types.length; index++) {
                Object value = given.get(index);
                if (types[index] == long.class) value = ((BigDecimal) value).longValueExact();
                else if (types[index] == double.class) value = ((BigDecimal) value).doubleValue();
                args[index] = value;
            }
            outcome.put("ok", true);
            outcome.put("value", method.invoke(null, args));
        } catch (Exception error) {
            Throwable cause = error instanceof InvocationTargetException ? error.getCause() : error;
            outcome.put("ok", false);
            outcome.put("error", "Error");
            outcome.put("message", String.valueOf(cause.getMessage()));
        }
        Map<String, Object> observation = new LinkedHashMap<>();
        observation.put("id", scenario.get("id"));
        observation.put("outcome", outcome);
        return observation;
    }

    private static Object observe(Class<?> json, Map<String, Object> plan, Map<String, Object> scenario) throws Exception {
        if (scenario.containsKey("webhook")) {
            return webhook(scenario);
        }
        if (scenario.containsKey("logic")) {
            return logic(scenario);
        }
        // Answers in order, the last one repeats; every request is recorded.
        List<Object> requests = java.util.Collections.synchronizedList(new ArrayList<>());
        List<?> answers = (List<?>) scenario.get("answers");
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", (exchange) -> {
            byte[] body = readAll(exchange.getRequestBody());
            Map<String, Object> headers = new LinkedHashMap<>();
            exchange.getRequestHeaders().forEach((name, values) -> headers.put(name.toLowerCase(java.util.Locale.ROOT), String.join(", ", values)));
            Map<String, Object> respond = asMap(answers.get(Math.min(requests.size(), answers.size() - 1)));
            Map<String, Object> received = new LinkedHashMap<>();
            requests.add(received);
            received.put("method", exchange.getRequestMethod());
            received.put("url", exchange.getRequestURI().getRawPath() + (exchange.getRequestURI().getRawQuery() == null ? "" : "?" + exchange.getRequestURI().getRawQuery()));
            received.put("headers", headers);
            received.put("body", new String(body, StandardCharsets.UTF_8));
            byte[] payload = new byte[0];
            if (respond.get("text") != null) {
                payload = ((String) respond.get("text")).getBytes(StandardCharsets.UTF_8);
            } else if (respond.get("json") != null) {
                exchange.getResponseHeaders().add("content-type", "application/json");
                try {
                    payload = ((String) call(json, "write", respond.get("json"))).getBytes(StandardCharsets.UTF_8);
                } catch (Exception error) {
                    throw new IOException(error);
                }
            }
            Object extra = respond.get("headers");
            if (extra != null) {
                asMap(extra).forEach((name, value) -> exchange.getResponseHeaders().add(name, String.valueOf(value)));
            }
            if (respond.get("delayMs") != null) {
                // The answer comes late: a call whose timeout is shorter ends with a timeout.
                try {
                    Thread.sleep(((BigDecimal) respond.get("delayMs")).longValue());
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                }
            }
            int status = ((BigDecimal) respond.get("status")).intValue();
            if (Boolean.TRUE.equals(respond.get("truncate"))) {
                // Content-Length is 16 bytes more than the body, then the connection closes.
                exchange.sendResponseHeaders(status, payload.length + 16L);
                OutputStream out = exchange.getResponseBody();
                out.write(payload);
                out.flush();
                exchange.close();
                return;
            }
            if (Boolean.TRUE.equals(respond.get("chunked"))) {
                // A length of 0 makes the server use chunked transfer coding; the body goes out in two chunks.
                exchange.sendResponseHeaders(status, 0);
                try (OutputStream out = exchange.getResponseBody()) {
                    int half = payload.length / 2;
                    out.write(payload, 0, half);
                    out.flush();
                    out.write(payload, half, payload.length - half);
                }
                return;
            }
            exchange.sendResponseHeaders(status, payload.length == 0 ? -1 : payload.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(payload);
            }
        });
        server.start();
        Map<String, Object> outcome = new LinkedHashMap<>();
        try {
            Object client = client(plan, scenario, "http://127.0.0.1:" + server.getAddress().getPort());
            Object value = invoke(client, scenario);
            if (Boolean.TRUE.equals(scenario.get("events"))) {
                // Server-sent events: every event the stream delivers, read through ServerSentEvent's accessors.
                List<Object> events = new ArrayList<>();
                for (Object event : (Iterable<?>) value) {
                    Map<String, Object> entry = new LinkedHashMap<>();
                    for (String field : new String[] {"event", "id", "data"}) {
                        entry.put(field, event.getClass().getMethod(field).invoke(event));
                    }
                    events.add(entry);
                }
                value = events;
            } else if (Boolean.TRUE.equals(scenario.get("all"))) {
                // The operation's iterator over every page, e.g. listPaymentsAll.
                List<Object> items = new ArrayList<>();
                for (Object item : (Iterable<?>) value) {
                    items.add(item);
                }
                value = items;
            }
            if (value instanceof java.util.Optional) {
                // An optional result: empty means the response had no content.
                value = ((java.util.Optional<?>) value).orElse(null);
            }
            outcome.put("ok", true);
            outcome.put("value", value instanceof byte[] ? new String((byte[]) value, StandardCharsets.UTF_8) : value);
        } catch (Exception error) {
            // One scenario's failure, including a setup problem, must not stop the others.
            Throwable cause = error instanceof InvocationTargetException ? error.getCause() : error;
            outcome.put("ok", false);
            outcome.put("error", errorName(cause));
            outcome.put("message", String.valueOf(cause.getMessage()));
        } finally {
            server.stop(0);
        }
        Map<String, Object> observation = new LinkedHashMap<>();
        observation.put("id", scenario.get("id"));
        observation.put("outcome", outcome);
        if (!requests.isEmpty()) {
            observation.put("received", requests.get(0));
            observation.put("requests", new ArrayList<>(requests));
        }
        return observation;
    }

    private static String errorName(Throwable error) {
        try {
            return String.valueOf(error.getClass().getMethod("name").invoke(error));
        } catch (ReflectiveOperationException missing) {
            return error.getClass().getSimpleName().replaceAll("Exception$", "Error");
        }
    }

    private static Object client(Map<String, Object> plan, Map<String, Object> scenario, String baseUrl) throws Exception {
        Object builder = Class.forName((String) plan.get("client")).getMethod("builder").invoke(null);
        for (Map.Entry<String, Object> entry : asMap(scenario.get("config")).entrySet()) {
            set(builder, entry.getKey(), entry.getValue());
        }
        set(builder, "baseUrl", baseUrl);
        set(builder, "timeoutMs", scenario.get("timeoutMs"));
        return builder.getClass().getMethod("build").invoke(builder);
    }

    private static void set(Object builder, String name, Object value) throws Exception {
        for (Method method : builder.getClass().getMethods()) {
            if (method.getName().equals(name) && method.getParameterCount() == 1) {
                method.invoke(builder, convert(value, method.getParameterTypes()[0]));
                return;
            }
        }
        throw new IllegalArgumentException("no builder option " + name);
    }

    private static Object invoke(Object client, Map<String, Object> scenario) throws Exception {
        List<Object> values = new ArrayList<>((List<?>) scenario.get("positional"));
        if (scenario.containsKey("body")) {
            values.add(scenario.get("body"));
        }
        Object params = scenario.get("params");
        if (params != null) {
            Map<String, Object> spec = asMap(params);
            Object builder = Class.forName((String) spec.get("class")).getMethod("builder").invoke(null);
            for (Map.Entry<String, Object> entry : asMap(spec.get("values")).entrySet()) {
                set(builder, entry.getKey(), entry.getValue());
            }
            values.add(builder.getClass().getMethod("build").invoke(builder));
        }
        for (Method method : client.getClass().getMethods()) {
            Class<?>[] declared = method.getParameterTypes();
            // The overloads taking CallOptions are for callers with per-call options; a scenario sends none.
            boolean withOptions = declared.length > 0 && declared[declared.length - 1].getSimpleName().equals("CallOptions");
            if (method.getName().equals(scenario.get("method")) && method.getParameterCount() == values.size() && !withOptions) {
                Object[] arguments = new Object[values.size()];
                for (int i = 0; i < arguments.length; i++) {
                    arguments[i] = convert(values.get(i), method.getParameterTypes()[i]);
                }
                return method.invoke(client, arguments);
            }
        }
        throw new IllegalArgumentException("no method " + scenario.get("method") + " taking " + values.size() + " arguments");
    }

    private static Object convert(Object value, Class<?> type) throws Exception {
        if (value == null || type.isInstance(value)) {
            return value;
        }
        if (type == Integer.class || type == int.class) {
            return ((BigDecimal) value).intValueExact();
        }
        if (type == Boolean.class || type == boolean.class) {
            return value;
        }
        if (type.getSimpleName().equals("RetryPolicy")) {
            // config.retry: the policy's fields by name (maxRetries, initialDelayMs, maxDelayMs, jitter, retryNonIdempotent, idempotencyHeader, autoIdempotencyKey).
            Object policy = type.getMethod("builder").invoke(null);
            for (Map.Entry<String, Object> field : asMap(value).entrySet()) {
                set(policy, field.getKey(), field.getValue());
            }
            return policy.getClass().getMethod("build").invoke(policy);
        }
        if (type == Long.class || type == long.class) {
            return ((BigDecimal) value).longValueExact();
        }
        if (type == Double.class || type == double.class) {
            return ((BigDecimal) value).doubleValue();
        }
        if (type == BigDecimal.class) {
            return new BigDecimal(String.valueOf(value));
        }
        if (type == String.class) {
            return value instanceof BigDecimal ? ((BigDecimal) value).toPlainString() : String.valueOf(value);
        }
        if (type == InputStream.class) {
            return new ByteArrayInputStream(String.valueOf(value).getBytes(StandardCharsets.UTF_8));
        }
        if (type == byte[].class) {
            return String.valueOf(value).getBytes(StandardCharsets.UTF_8);
        }
        if (type.getSimpleName().equals("MultipartForm")) {
            // A multipart body is described as parts; files are sent as UTF-8 bytes.
            Object form = type.getConstructor().newInstance();
            for (Object item : (List<?>) asMap(value).get("parts")) {
                Map<String, Object> part = asMap(item);
                String name = String.valueOf(part.get("name"));
                String text = String.valueOf(part.get("value"));
                if (part.get("filename") == null) {
                    form = type.getMethod("field", String.class, String.class).invoke(form, name, text);
                } else {
                    Object contentType = part.get("contentType");
                    form = type.getMethod("file", String.class, String.class, String.class, byte[].class).invoke(form, name, String.valueOf(part.get("filename")), contentType == null ? null : String.valueOf(contentType), text.getBytes(StandardCharsets.UTF_8));
                }
            }
            return form;
        }
        Method fromJson = type.getMethod("fromJson", Object.class);
        return fromJson.invoke(null, value);
    }
}
