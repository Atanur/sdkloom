// Decodes and re-encodes schema samples with a generated Java SDK. JDK only; the SDK is reached through reflection.
//
// Reads {"package", "cases": [{"id", "type", "union", "value"}]} as JSON on stdin and prints
// [{"id", "outcome": {"ok", "value"} | {"ok", "error", "message"}}] as JSON on stdout.

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public final class SchemaRoundTrip {

    /** InputStream.readAllBytes needs Java 9; the harness also runs Java 8 variants. */
    private static byte[] readAll(java.io.InputStream stream) throws java.io.IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        for (int read = stream.read(chunk); read != -1; read = stream.read(chunk)) {
            out.write(chunk, 0, read);
        }
        return out.toByteArray();
    }
    private SchemaRoundTrip() {
    }

    @SuppressWarnings("unchecked")
    public static void main(String[] args) throws Exception {
        Class<?> json = Class.forName(args[0]);
        Map<String, Object> plan = (Map<String, Object>) json.getMethod("parse", String.class)
            .invoke(null, new String(readAll(System.in), StandardCharsets.UTF_8));
        List<Object> results = new ArrayList<>();
        for (Object item : (List<?>) plan.get("cases")) {
            Map<String, Object> scenario = (Map<String, Object>) item;
            Map<String, Object> outcome = new LinkedHashMap<>();
            try {
                outcome.put("value", roundTrip((String) plan.get("package"), scenario));
                outcome.put("ok", true);
            } catch (Exception error) {
                Throwable cause = error instanceof InvocationTargetException ? error.getCause() : error;
                outcome.put("ok", false);
                outcome.put("error", cause.getClass().getSimpleName());
                outcome.put("message", String.valueOf(cause.getMessage()));
            }
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("id", scenario.get("id"));
            result.put("outcome", outcome);
            results.add(result);
        }
        System.out.print(json.getMethod("write", Object.class).invoke(null, results));
    }

    private static Object roundTrip(String pkg, Map<String, Object> scenario) throws Exception {
        Class<?> type = Class.forName(pkg + "." + scenario.get("type"));
        Object decoded = type.getMethod("fromJson", Object.class).invoke(null, scenario.get("value"));
        if (Boolean.TRUE.equals(scenario.get("union"))) {
            // A union interface has a static encode; a oneOf wrapper writes itself like a model.
            try {
                return type.getMethod("encode", type).invoke(null, decoded);
            } catch (NoSuchMethodException none) {
                return type.getMethod("toJson").invoke(decoded);
            }
        }
        Method toJson = type.getMethod("toJson");
        return toJson.invoke(decoded);
    }
}
