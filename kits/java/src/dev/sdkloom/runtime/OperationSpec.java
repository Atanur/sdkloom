// sdkloom Java kit: how to call one operation.
package dev.sdkloom.runtime;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

// @block       client.spec
// @summary     Everything the runtime needs to call one operation: method, path, parameters, body and result kinds, the result decoder, named errors and operation middleware.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
// @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-ERR-001
public final class OperationSpec {
    /** Where a parameter goes: "path", "query" or "header". */
    public static final class Param {
        final String name;
        final String location;

        Param(String name, String location) {
            this.name = name;
            this.location = location;
        }
    }

    final String name;
    final String method;
    final String path;
    final List<Param> params;
    /** "json", "form", "bytes", "stream", "multipart" or null. */
    final String body;
    /** "json", "text", "bytes", "stream", "events" (server-sent events; decode reads each event's data, null keeps text) or null. */
    final String result;
    /** The Content-Type of a json, bytes or stream body when it is not the default, or null. */
    final String contentType;
    /** The Accept header when it is not the default of the result kind, or null. */
    final String accept;
    /** A 204 or an empty body gives Optional.empty() instead of an error. */
    final boolean optional;
    /** The named parts of a typed multipart body, or null. */
    final List<MultipartForm.PartSpec> parts;
    final Decoder<?> decode;
    final Map<Integer, ErrorFactory> errors;
    final List<String> use;
    /** Names of SDK-wide middleware this operation does not run. */
    final List<String> skip;
    /** The first API version that has the operation, or null. */
    final String since;

    private OperationSpec(Builder builder) {
        this.since = builder.since;
        this.name = builder.name;
        this.method = builder.method;
        this.path = builder.path;
        this.params = Collections.unmodifiableList(new ArrayList<>(builder.params));
        this.body = builder.body;
        this.result = builder.result;
        this.contentType = builder.contentType;
        this.accept = builder.accept;
        this.optional = builder.optional;
        this.parts = builder.parts == null ? null : Collections.unmodifiableList(new ArrayList<>(builder.parts));
        this.decode = builder.decode;
        this.errors = Collections.unmodifiableMap(new LinkedHashMap<>(builder.errors));
        this.use = Collections.unmodifiableList(new ArrayList<>(builder.use));
        this.skip = Collections.unmodifiableList(new ArrayList<>(builder.skip));
    }

    public static Builder builder(String name, String method, String path) {
        return new Builder(name, method, path);
    }

    public String name() {
        return name;
    }

    public static final class Builder {
        private final String name;
        private final String method;
        private final String path;
        private final List<Param> params = new ArrayList<>();
        private String body;
        private String result;
        private String contentType;
        private String accept;
        private boolean optional;
        private List<MultipartForm.PartSpec> parts;
        private Decoder<?> decode;
        private final Map<Integer, ErrorFactory> errors = new LinkedHashMap<>();
        private final List<String> use = new ArrayList<>();
        private final List<String> skip = new ArrayList<>();
        private String since;

        private Builder(String name, String method, String path) {
            this.name = name;
            this.method = method;
            this.path = path;
        }

        public Builder param(String paramName, String location) {
            params.add(new Param(paramName, location));
            return this;
        }

        public Builder body(String kind) {
            this.body = kind;
            return this;
        }

        public Builder result(String kind) {
            this.result = kind;
            return this;
        }

        public Builder contentType(String mediaType) {
            this.contentType = mediaType;
            return this;
        }

        public Builder accept(String mediaType) {
            this.accept = mediaType;
            return this;
        }

        /** The result may be absent: a 204 or an empty body gives Optional.empty(). */
        public Builder optional() {
            this.optional = true;
            return this;
        }

        /** Names a part of a typed multipart body. */
        public Builder part(String partName, boolean file, boolean optionalPart, String partContentType) {
            if (parts == null) {
                parts = new ArrayList<>();
            }
            parts.add(new MultipartForm.PartSpec(partName, file, optionalPart, partContentType));
            return this;
        }

        public Builder decode(Decoder<?> decoder) {
            this.decode = decoder;
            return this;
        }

        public Builder error(int status, ErrorFactory factory) {
            errors.put(status, factory);
            return this;
        }

        public Builder since(String version) {
            this.since = version;
            return this;
        }

        public Builder use(String middleware) {
            use.add(middleware);
            return this;
        }

        /** Leaves an SDK-wide middleware out of this operation's chain (a public endpoint skips authentication). */
        public Builder skip(String middleware) {
            skip.add(middleware);
            return this;
        }

        public OperationSpec build() {
            return new OperationSpec(this);
        }
    }
}
// @end
