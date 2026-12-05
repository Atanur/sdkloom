// sdkloom Java kit: verifying the signature of a webhook the API sent.
package dev.sdkloom.runtime;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

// @block       webhooks.verify
// @summary     Verifies a webhook's HMAC-SHA256 signature as the definition describes it (signed text from the body and headers, several signatures in one header, an optional timestamp tolerance against replays), comparing in constant time, and throws WebhookSignatureException.
// @versions    >=8
// @source      [1] https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
// @quote       [1] "When verifying symmetric signatures, use a constant time comparison function to compare the calculated with the expected signature."
// @quote       [1] "The signature header is a space delimited list of signatures associated with this webhook."
// @source      [2] https://docs.oracle.com/javase/8/docs/api/javax/crypto/Mac.html
// @quote       [2] "This class provides the functionality of a "Message Authentication Code" (MAC) algorithm."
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
        final String header;
        final String encoding;
        final String prefix;
        final String separator;
        final String signed;
        final String timestampHeader;
        final long toleranceSeconds;
        final String secret;
        final String secretPrefix;

        public Signature(String header, String encoding, String prefix, String separator, String signed, String timestampHeader, long toleranceSeconds, String secret, String secretPrefix) {
            this.header = header;
            this.encoding = encoding;
            this.prefix = prefix == null ? "" : prefix;
            this.separator = separator;
            this.signed = signed;
            this.timestampHeader = timestampHeader;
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

    private static byte[] hmacSha256(byte[] key, byte[] message) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            return mac.doFinal(message);
        } catch (GeneralSecurityException impossible) {
            throw new IllegalStateException("HmacSHA256 is not available", impossible);
        }
    }

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder();
        for (byte value : bytes) {
            out.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        }
        return out.toString();
    }

    /** Throws WebhookSignatureException unless one of the header's signatures is the HMAC of the signed text, made in time. */
    public static void verify(Signature signature, byte[] body, Map<String, String> headers, String secret, long nowSeconds) {
        if (signature.timestampHeader != null) {
            String stamp = header(headers, signature.timestampHeader);
            stamp = stamp == null ? "" : stamp.trim();
            if (!TIMESTAMP.matcher(stamp).matches()) {
                throw new WebhookSignatureException("missing or invalid " + signature.timestampHeader + " header");
            }
            if (Math.abs(nowSeconds - Long.parseLong(stamp)) > signature.toleranceSeconds) {
                throw new WebhookSignatureException("the webhook was signed at " + stamp + ", more than " + signature.toleranceSeconds + " s from now");
            }
        }
        String given = header(headers, signature.header);
        if (given == null) {
            throw new WebhookSignatureException("missing " + signature.header + " header");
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
        String keyText = signature.secretPrefix != null && secret.startsWith(signature.secretPrefix) ? secret.substring(signature.secretPrefix.length()) : secret;
        byte[] key;
        try {
            key = signature.secret.equals("base64") ? Base64.getDecoder().decode(keyText) : keyText.getBytes(StandardCharsets.UTF_8);
        } catch (IllegalArgumentException invalid) {
            throw new WebhookSignatureException("the secret is not valid base64");
        }
        byte[] digest = hmacSha256(key, message.toByteArray());
        byte[] expected = (signature.encoding.equals("hex") ? hex(digest) : Base64.getEncoder().encodeToString(digest)).getBytes(StandardCharsets.US_ASCII);
        String[] candidates = signature.separator == null ? new String[] {given} : given.split(Pattern.quote(signature.separator), -1);
        boolean matched = false;
        for (String candidate : candidates) {
            if (candidate.startsWith(signature.prefix)) {
                // MessageDigest.isEqual compares in constant time.
                matched |= MessageDigest.isEqual(candidate.substring(signature.prefix.length()).getBytes(StandardCharsets.UTF_8), expected);
            }
        }
        if (!matched) {
            throw new WebhookSignatureException("no signature matches: the webhook was not signed with this secret, or was changed after signing");
        }
    }
}
// @end
