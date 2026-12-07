// sdkloom Java kit: verifying the signature of a webhook the API sent.
package dev.sdkloom.runtime;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

// @block       webhooks.verify
// @summary     Verifies a webhook's HMAC signature (SHA-1, SHA-256 or SHA-512) as the definition describes it (signed text from the body, headers and composite-header parameters; several signatures in one header, or a composite header like Stripe's t=...,v1=...; an optional timestamp tolerance against replays; one secret or a list of them for rotation), comparing in constant time, and throws WebhookSignatureException.
// @versions    >=8
// @source      [1] https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
// @quote       [1] "When verifying symmetric signatures, use a constant time comparison function to compare the calculated with the expected signature."
// @quote       [1] "The signature header is a space delimited list of signatures associated with this webhook."
// @source      [2] https://docs.oracle.com/javase/8/docs/api/javax/crypto/Mac.html
// @quote       [2] "This class provides the functionality of a "Message Authentication Code" (MAC) algorithm."
// @source      [3] https://docs.stripe.com/webhooks
// @quote       [3] "To mitigate such attacks, Stripe includes a timestamp in the Stripe-Signature header."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/WebhooksTest.java
// @requirement SDKL-HOOK-001
public final class Webhooks {
    private static final Pattern PLACEHOLDER = Pattern.compile("\\{([^{}]*)\\}");
    private static final Pattern TIMESTAMP = Pattern.compile("[0-9]{1,15}");

    private Webhooks() {
    }

    /** How a webhook is signed; the same fields as the definition's hmacSignature(). Null for absent options. */
    public static final class Signature {
        final String algorithm;
        final String header;
        final String encoding;
        final String prefix;
        final String separator;
        final String compositeSeparator;
        final String signatureKey;
        final String signed;
        final String timestampHeader;
        final String timestampKey;
        final long toleranceSeconds;
        final String secret;
        final String secretPrefix;

        /**
         * @param algorithm "sha1", "sha256" or "sha512"; null is "sha256"
         * @param compositeSeparator separates the key=value parameters of a composite header such as Stripe's t=...,v1=...; null otherwise
         * @param signatureKey the composite parameter that holds a signature
         * @param timestampHeader the header that holds the timestamp, null when there is none or it is a composite parameter
         * @param timestampKey the composite parameter that holds the timestamp, null otherwise
         */
        public Signature(String algorithm, String header, String encoding, String prefix, String separator, String compositeSeparator, String signatureKey, String signed, String timestampHeader, String timestampKey, long toleranceSeconds, String secret, String secretPrefix) {
            this.algorithm = algorithm == null ? "sha256" : algorithm;
            this.header = header;
            this.encoding = encoding;
            this.prefix = prefix == null ? "" : prefix;
            this.separator = separator;
            this.compositeSeparator = compositeSeparator;
            this.signatureKey = signatureKey;
            this.signed = signed;
            this.timestampHeader = timestampHeader;
            this.timestampKey = timestampKey;
            this.toleranceSeconds = toleranceSeconds;
            this.secret = secret;
            this.secretPrefix = secretPrefix;
        }
    }

    private static String header(Map<String, String> headers, String name) {
        for (Map.Entry<String, String> entry : headers.entrySet()) {
            if (entry.getKey() != null && entry.getKey().toLowerCase(Locale.ROOT).equals(name)) {
                return entry.getValue();
            }
        }
        return null;
    }

    private static String hmacName(String algorithm) {
        switch (algorithm) {
            case "sha1":
                return "HmacSHA1";
            case "sha256":
                return "HmacSHA256";
            case "sha512":
                return "HmacSHA512";
            default:
                throw new WebhookSignatureException("unsupported signature algorithm " + algorithm);
        }
    }

    private static byte[] hmac(String name, byte[] key, byte[] message) {
        try {
            Mac mac = Mac.getInstance(name);
            mac.init(new SecretKeySpec(key, name));
            return mac.doFinal(message);
        } catch (GeneralSecurityException impossible) {
            throw new IllegalStateException(name + " is not available", impossible);
        }
    }

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder();
        for (byte value : bytes) {
            out.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        }
        return out.toString();
    }

    private static void checkTimestamp(String stamp, String label, long toleranceSeconds, long nowSeconds) {
        String trimmed = stamp == null ? "" : stamp.trim();
        if (!TIMESTAMP.matcher(trimmed).matches()) {
            throw new WebhookSignatureException("missing or invalid " + label);
        }
        if (Math.abs(nowSeconds - Long.parseLong(trimmed)) > toleranceSeconds) {
            throw new WebhookSignatureException("the webhook was signed at " + trimmed + ", more than " + toleranceSeconds + " s from now");
        }
    }

    /** The key=value parameters of a composite header, in order; items without "=" are ignored. */
    private static List<String[]> parameters(String given, String separator) {
        List<String[]> parameters = new ArrayList<>();
        for (String item : given.split(Pattern.quote(separator), -1)) {
            int at = item.indexOf('=');
            if (at >= 0) {
                parameters.add(new String[] {item.substring(0, at).trim(), item.substring(at + 1).trim()});
            }
        }
        return parameters;
    }

    private static String parameter(List<String[]> parameters, String key) {
        for (String[] entry : parameters) {
            if (entry[0].equals(key)) {
                return entry[1];
            }
        }
        return null;
    }

    /** Like {@link #verify(Signature, byte[], Map, List, long)} with one secret. */
    public static void verify(Signature signature, byte[] body, Map<String, String> headers, String secret, long nowSeconds) {
        verify(signature, body, headers, Collections.singletonList(secret), nowSeconds);
    }

    /**
     * Throws WebhookSignatureException unless one of the header's signatures is the HMAC of the signed text for one of the
     * secrets, made in time. Pass the current and previous secrets while the sender rotates its secret.
     */
    public static void verify(Signature signature, byte[] body, Map<String, String> headers, List<String> secrets, long nowSeconds) {
        if (secrets.isEmpty()) {
            throw new WebhookSignatureException("no secret was given to verify the webhook with");
        }
        String algorithm = hmacName(signature.algorithm);
        if (signature.timestampHeader != null) {
            checkTimestamp(header(headers, signature.timestampHeader), signature.timestampHeader + " header", signature.toleranceSeconds, nowSeconds);
        }
        String given = header(headers, signature.header);
        if (given == null) {
            throw new WebhookSignatureException("missing " + signature.header + " header");
        }
        List<String[]> parts = signature.compositeSeparator == null ? Collections.<String[]>emptyList() : parameters(given, signature.compositeSeparator);
        if (signature.timestampKey != null) {
            checkTimestamp(parameter(parts, signature.timestampKey), signature.timestampKey + " in the " + signature.header + " header", signature.toleranceSeconds, nowSeconds);
        }
        ByteArrayOutputStream message = new ByteArrayOutputStream();
        Matcher matcher = PLACEHOLDER.matcher(signature.signed);
        int last = 0;
        while (matcher.find()) {
            byte[] literal = signature.signed.substring(last, matcher.start()).getBytes(StandardCharsets.UTF_8);
            message.write(literal, 0, literal.length);
            String name = matcher.group(1);
            byte[] value;
            if (name.equals("body")) {
                value = body;
            } else if (name.startsWith("@")) {
                String found = parameter(parts, name.substring(1));
                if (found == null) {
                    throw new WebhookSignatureException("missing " + name.substring(1) + " in the " + signature.header + " header");
                }
                value = found.getBytes(StandardCharsets.UTF_8);
            } else {
                String found = header(headers, name);
                if (found == null) {
                    throw new WebhookSignatureException("missing " + name + " header");
                }
                value = found.getBytes(StandardCharsets.UTF_8);
            }
            message.write(value, 0, value.length);
            last = matcher.end();
        }
        byte[] tail = signature.signed.substring(last).getBytes(StandardCharsets.UTF_8);
        message.write(tail, 0, tail.length);
        byte[] signedText = message.toByteArray();
        List<String> candidates = new ArrayList<>();
        if (signature.compositeSeparator != null) {
            for (String[] entry : parts) {
                if (entry[0].equals(signature.signatureKey)) {
                    candidates.add(entry[1]);
                }
            }
        } else {
            String[] pieces = signature.separator == null ? new String[] {given} : given.split(Pattern.quote(signature.separator), -1);
            for (String piece : Arrays.asList(pieces)) {
                if (piece.startsWith(signature.prefix)) {
                    candidates.add(piece.substring(signature.prefix.length()));
                }
            }
        }
        boolean matched = false;
        int unusable = 0;
        for (String text : secrets) {
            String keyText = signature.secretPrefix != null && text.startsWith(signature.secretPrefix) ? text.substring(signature.secretPrefix.length()) : text;
            byte[] key;
            try {
                key = signature.secret.equals("base64") ? Base64.getDecoder().decode(keyText) : keyText.getBytes(StandardCharsets.UTF_8);
            } catch (IllegalArgumentException invalid) {
                unusable++;
                continue;
            }
            byte[] digest = hmac(algorithm, key, signedText);
            byte[] expected = (signature.encoding.equals("hex") ? hex(digest) : Base64.getEncoder().encodeToString(digest)).getBytes(StandardCharsets.US_ASCII);
            for (String candidate : candidates) {
                // MessageDigest.isEqual compares in constant time; every candidate is compared with every secret.
                matched |= MessageDigest.isEqual(candidate.getBytes(StandardCharsets.UTF_8), expected);
            }
        }
        if (matched) {
            return;
        }
        if (unusable == secrets.size()) {
            throw new WebhookSignatureException("the secret is not valid base64");
        }
        throw new WebhookSignatureException("no signature matches: the webhook was not signed with this secret, or was changed after signing");
    }
}
// @end
