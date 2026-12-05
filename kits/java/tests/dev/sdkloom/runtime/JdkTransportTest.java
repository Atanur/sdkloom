// @requirement SDKL-HTTP-004
package dev.sdkloom.runtime;

import java.net.ProxySelector;
import javax.net.ssl.SSLContext;

public class JdkTransportTest extends TransportContract {
    @Override
    protected Transport transport(ProxySelector proxy, SSLContext sslContext) {
        return new JdkTransport(proxy, sslContext);
    }
}
