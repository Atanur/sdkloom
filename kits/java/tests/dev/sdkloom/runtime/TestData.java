// Literals for the kit's tests that also compile for Java 8, where List.of, Map.of and Map.entry do not exist.
package dev.sdkloom.runtime;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.AbstractMap;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

final class TestData {
    private TestData() {
    }

    @SafeVarargs
    static <T> List<T> listOf(T... items) {
        return Collections.unmodifiableList(new ArrayList<>(Arrays.asList(items)));
    }

    @SafeVarargs
    static <T> Set<T> setOf(T... items) {
        return Collections.unmodifiableSet(new LinkedHashSet<>(Arrays.asList(items)));
    }

    /** mapOf("a", 1, "b", 2): keys and values alternate. */
    @SuppressWarnings("unchecked")
    static <K, V> Map<K, V> mapOf(Object... keysAndValues) {
        Map<K, V> map = new LinkedHashMap<>();
        for (int index = 0; index < keysAndValues.length; index += 2) {
            map.put((K) keysAndValues[index], (V) keysAndValues[index + 1]);
        }
        return Collections.unmodifiableMap(map);
    }

    static <K, V> Map.Entry<K, V> entry(K key, V value) {
        return new AbstractMap.SimpleImmutableEntry<>(key, value);
    }

    static byte[] readAll(InputStream stream) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        for (int read = stream.read(chunk); read != -1; read = stream.read(chunk)) {
            out.write(chunk, 0, read);
        }
        return out.toByteArray();
    }
}
