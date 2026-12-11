// sdkloom C# kit: retries with backoff, Retry-After and idempotency keys.

using System;
using System.Globalization;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime
{
    // @block       client.retry
    // @summary     Built-in retries, off by default: a 408, 429 or 5xx response or a network or timeout TransportException is sent again up to MaxRetries times, after min(MaxDelayMs, InitialDelayMs * 2^(n-1)) milliseconds (times a random factor in [0.5, 1.0) with Jitter) or the response's Retry-After (delta-seconds or HTTP-date, capped at MaxDelayMs, no jitter), waited on the client's clock so a cancelled call stops waiting. A POST or PATCH is repeated only with an idempotency header (the call's IdempotencyKey, or a UUID made once with AutoIdempotencyKey and sent on every attempt) or RetryNonIdempotent. Cancellation is never retried.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-10.2.3
    // @quote       [1] "The Retry-After field value can be either an HTTP-date or a number of seconds to delay after receiving the response."
    // @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2
    // @quote       [2] "Of the request methods defined by this specification, PUT, DELETE, and safe request methods are idempotent."
    // @retrieved   2026-12-11
    // @tests       tests/RetryTests.cs
    // @requirement SDKL-RETRY-001
    // @requirement SDKL-RETRY-002
    // @requirement SDKL-RETRY-003
    // @requirement SDKL-ERR-004
    // @requirement SDKL-LIFE-002

    /// <summary>When and how a call is sent again. Off by default (MaxRetries is 0); set on Options.Retry or per call on CallOptions.Retry.</summary>
    public sealed class RetryPolicy
    {
        /// <summary>Retries after the first attempt.</summary>
        public int MaxRetries { get; set; }

        /// <summary>The delay before the first retry, in milliseconds.</summary>
        public long InitialDelayMs { get; set; } = 500;

        /// <summary>The longest delay, also the cap for Retry-After, in milliseconds.</summary>
        public long MaxDelayMs { get; set; } = 30000;

        /// <summary>Multiplies each backoff delay by a random factor in [0.5, 1.0).</summary>
        public bool Jitter { get; set; } = true;

        /// <summary>Repeat a POST or PATCH even without an idempotency key.</summary>
        public bool RetryNonIdempotent { get; set; }

        /// <summary>The header an idempotency key is sent in.</summary>
        public string IdempotencyHeader { get; set; } = "Idempotency-Key";

        /// <summary>Give a POST or PATCH that has no key a random UUID v4 key, the same for every attempt.</summary>
        public bool AutoIdempotencyKey { get; set; }
    }

    /// <summary>Wall-clock time for a clock that has it; Retry-After's HTTP-date is compared with it.</summary>
    public interface IWallClock
    {
        DateTimeOffset UtcNow();
    }

    /// <summary>The retry loop and its pieces.</summary>
    public static class Retries
    {
        private const double JitterFloor = 0.5;
        private const long MillisPerSecond = 1000;
        private static readonly string[] RepeatableMethods = { "GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE" };
        private static readonly string[] KeyedMethods = { "POST", "PATCH" };
        private static readonly object Gate = new object();
        private static readonly Random Source = new Random();

        /// <summary>True for 408, 429 and 5xx.</summary>
        public static bool IsRetryableStatus(int status) => status == 408 || status == 429 || (status >= 500 && status <= 599);

        /// <summary>True when the request may be sent again: an idempotent method, an idempotency header, or RetryNonIdempotent.</summary>
        public static bool MayRepeat(RetryPolicy policy, HttpRequest request) =>
            policy.RetryNonIdempotent
            || RepeatableMethods.Contains(request.Method.ToUpperInvariant())
            || request.Header(policy.IdempotencyHeader) != null;

        /// <summary>min(MaxDelayMs, InitialDelayMs * 2^(attempt-1)), times a factor in [0.5, 1.0) with Jitter; attempt counts from 1.</summary>
        public static long BackoffMs(RetryPolicy policy, int attempt)
        {
            var delay = Math.Min((double)policy.MaxDelayMs, policy.InitialDelayMs * Math.Pow(2, Math.Max(0, attempt - 1)));
            if (policy.Jitter)
            {
                double factor;
                lock (Gate)
                {
                    factor = JitterFloor + (JitterFloor * Source.NextDouble());
                }

                delay *= factor;
            }

            return Math.Max(0, (long)delay);
        }

        /// <summary>
        /// The wait a Retry-After value asks for, in milliseconds, at least 0 and at most maxDelayMs; null when the value is
        /// absent or unreadable. An HTTP-date is compared with the clock's wall time (IWallClock, else the system's).
        /// </summary>
        public static long? RetryAfterMs(string? value, IClock clock, long maxDelayMs)
        {
            var text = value?.Trim();
            if (string.IsNullOrEmpty(text))
            {
                return null;
            }

            if (text!.All(digit => digit >= '0' && digit <= '9'))
            {
                if (!long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out var seconds) || seconds > maxDelayMs / MillisPerSecond + 1)
                {
                    return maxDelayMs;
                }

                return Math.Min(maxDelayMs, seconds * MillisPerSecond);
            }

            if (!DateTimeOffset.TryParseExact(text, "r", CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var date))
            {
                return null;
            }

            var now = clock is IWallClock wall ? wall.UtcNow() : DateTimeOffset.UtcNow;
            var wait = (date - now).TotalMilliseconds;
            return wait <= 0 ? 0 : wait >= maxDelayMs ? maxDelayMs : (long)wait;
        }

        /// <summary>
        /// Sends the request through attempt, and again while the outcome is retryable, the method may be repeated and
        /// retries are left. The response of the last attempt is returned (the caller turns a non-2xx into an error); the
        /// last transport error is thrown. Cancellation (OperationCanceledException) is never retried.
        /// </summary>
        public static async Task<HttpResponse> Run(RetryPolicy policy, IClock clock, CancellationToken cancellationToken, HttpRequest request, Next attempt)
        {
            var current = request;
            if (policy.AutoIdempotencyKey && KeyedMethods.Contains(current.Method.ToUpperInvariant()) && current.Header(policy.IdempotencyHeader) == null)
            {
                current = current.WithHeader(policy.IdempotencyHeader, Guid.NewGuid().ToString());
            }

            for (var number = 1; ; number++)
            {
                var canRetry = number <= policy.MaxRetries && MayRepeat(policy, current);
                long wait;
                try
                {
                    var response = await attempt(current).ConfigureAwait(false);
                    if (!canRetry || !IsRetryableStatus(response.Status))
                    {
                        return response;
                    }

                    response.Stream?.Dispose();
                    wait = RetryAfterMs(response.Header("retry-after"), clock, policy.MaxDelayMs) ?? BackoffMs(policy, number);
                }
                catch (TransportException error) when (error.Retryable && canRetry)
                {
                    wait = BackoffMs(policy, number);
                }

                await clock.Sleep(wait, cancellationToken).ConfigureAwait(false);
            }
        }
    }

    // @end
}
