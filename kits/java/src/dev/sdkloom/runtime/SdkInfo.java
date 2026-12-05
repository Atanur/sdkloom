// sdkloom Java kit: which generated SDK a middleware runs in.
package dev.sdkloom.runtime;

// @block       context.sdk
// @summary     The name, version and language of the generated SDK, shown to middleware as ctx.sdk(), e.g. for a User-Agent such as "acme-java/1.2.0".
// @versions    >=11
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-10.1.5
// @quote       [1] "The "User-Agent" header field contains information about the user agent originating the request, which is often used by servers to help identify the scope of reported interoperability problems, to work around or tailor responses to avoid particular user agent limitations, and for analytics regarding browser or operating system use."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-PIPE-002
public final class SdkInfo {
    public static final SdkInfo UNKNOWN = new SdkInfo("", "", "java");

    private final String name;
    private final String version;
    private final String language;

    public SdkInfo(String name, String version, String language) {
        this.name = name;
        this.version = version;
        this.language = language;
    }

    public String name() {
        return name;
    }

    public String version() {
        return version;
    }

    /** "java" for the generated Java SDK. */
    public String language() {
        return language;
    }
}
// @end
