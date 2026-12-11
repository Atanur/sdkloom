// @requirement SDKL-HTTP-004
#pragma warning disable SYSLIB0057
using System;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime.Tests
{
    public static class TlsTests
    {
        private static X509Certificate2 Authority(string name)
        {
            using var key = RSA.Create(2048);
            var request = new CertificateRequest("CN=" + name, key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            request.CertificateExtensions.Add(new X509BasicConstraintsExtension(true, false, 0, true));
            request.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.KeyCertSign, true));
            var authority = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddDays(1));
            return new X509Certificate2(authority.Export(X509ContentType.Pfx));
        }

        private static X509Certificate2 Issue(X509Certificate2 authority, string name, bool server)
        {
            using var key = RSA.Create(2048);
            var request = new CertificateRequest("CN=" + name, key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            request.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
            request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(new OidCollection { new Oid(server ? "1.3.6.1.5.5.7.3.1" : "1.3.6.1.5.5.7.3.2") }, false));
            if (server)
            {
                var names = new SubjectAlternativeNameBuilder();
                names.AddIpAddress(IPAddress.Loopback);
                request.CertificateExtensions.Add(names.Build());
            }

            var serial = new byte[8];
            RandomNumberGenerator.Create().GetBytes(serial);
            using var issued = request.Create(authority, DateTimeOffset.UtcNow.AddHours(-1), DateTimeOffset.UtcNow.AddHours(12), serial);
            using var withKey = issued.CopyWithPrivateKey(key);
            return new X509Certificate2(withKey.Export(X509ContentType.Pfx));
        }

        private static X509Certificate2Collection Collection(X509Certificate2 certificate) => new X509Certificate2Collection(new X509Certificate2(certificate.RawData));

        /// <summary>A one-request HTTPS server; returns its URL and the certificate the client presented (null when none).</summary>
        private static (string Url, Task<string?> ClientCertificate) ServeTls(X509Certificate2 certificate)
        {
            var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            var url = "https://127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port;
            var seen = Task.Run<string?>(async () =>
            {
                try
                {
                    using var client = await listener.AcceptTcpClientAsync().ConfigureAwait(false);
                    using var tls = new SslStream(client.GetStream(), false, (sender, presented, chain, errors) => true);
                    await tls.AuthenticateAsServerAsync(certificate, true, System.Security.Authentication.SslProtocols.None, false).ConfigureAwait(false);
                    var reader = new StreamReader(tls, Encoding.ASCII);
                    for (var line = await reader.ReadLineAsync().ConfigureAwait(false); !string.IsNullOrEmpty(line); line = await reader.ReadLineAsync().ConfigureAwait(false))
                    {
                    }

                    var bytes = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
                    await tls.WriteAsync(bytes, 0, bytes.Length).ConfigureAwait(false);
                    await tls.FlushAsync().ConfigureAwait(false);
                    return tls.RemoteCertificate?.GetCertHashString();
                }
                catch (Exception)
                {
                    // The client refused the server certificate.
                    return null;
                }
                finally
                {
                    listener.Stop();
                }
            });
            return (url, seen);
        }

        public static async Task TrustedRootsDecideWhichServerCertificateIsAccepted()
        {
            var authority = Authority("trusted-ca");
            var server = Issue(authority, "server", true);
            var (url, _) = ServeTls(server);

            var response = await new HttpClientTransport(null, Collection(authority)).Send(new HttpRequest("GET", url + "/"), new SendOptions(10000, CancellationToken.None));

            Check.Equal(200, response.Status);
        }

        public static async Task AServerCertificateFromAnotherAuthorityIsRefused()
        {
            var server = Issue(Authority("server-ca"), "server", true);
            var (url, _) = ServeTls(server);

            var error = await Check.ThrowsAsync<TransportException>(() => new HttpClientTransport(null, Collection(Authority("other-ca"))).Send(new HttpRequest("GET", url + "/"), new SendOptions(10000, CancellationToken.None)));

            Check.Equal("TransportError", error.Name);
        }

        public static async Task ClientCertificatesAreOfferedToTheServer()
        {
            var authority = Authority("mtls-ca");
            var server = Issue(authority, "server", true);
            var client = Issue(authority, "client", false);
            var (url, seen) = ServeTls(server);

            var response = await new HttpClientTransport(new X509Certificate2Collection(client), Collection(authority)).Send(new HttpRequest("GET", url + "/"), new SendOptions(10000, CancellationToken.None));

            Check.Equal(200, response.Status);
            Check.Equal(client.GetCertHashString(), await seen.ConfigureAwait(false));
        }
    }
}
