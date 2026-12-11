// sdkloom C# kit: errors.

using System;

namespace Sdkloom.Runtime
{
    // @block       errors.api_error
    // @summary     One exception family for every failure: ApiException for an HTTP error response (with status, decoded body, request id (x-request-id, request-id or x-amzn-requestid, also in its message) and whether a retry may succeed (408, 429 and 5xx; TransportException: network and timeout); each declared error is a subclass), TransportException for a failed request, DecodeException for an unexpected response body, and SdkException for an error a middleware threw.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
    // @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
    // @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
    // @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
    // @retrieved   2026-12-05
    // @tests       tests/ClientTests.cs
    // @requirement SDKL-ERR-001
    // @requirement SDKL-ERR-002
    // @requirement SDKL-ERR-004

    /// <summary>Every failure of a call; Name is the declared error's name for HTTP errors, else "TransportError", "DecodeError" or "Error".</summary>
    public class SdkException : Exception
    {
        public SdkException(string message)
            : base(message)
        {
        }

        public SdkException(string message, Exception? inner)
            : base(message, inner)
        {
        }

        public virtual string Name => "Error";
    }

    /// <summary>A non-2xx response. Declared errors are subclasses, e.g. PaymentNotFoundException; others are ApiException with Name "ApiError".</summary>
    public class ApiException : SdkException
    {
        private const int RequestTimeout = 408;
        private const int TooManyRequests = 429;
        private const int FirstServerError = 500;
        private readonly string _name;

        public ApiException(string name, int status, Json body, HttpResponse response)
            : base(Describe(name, status, response))
        {
            _name = name;
            Status = status;
            Body = body;
            Response = response;
            RequestId = Observe.RequestIdOf(response);
        }

        public override string Name => _name;

        /// <summary>"NotFound: HTTP 404 (request id r1)". The body is not in the message: it can echo credentials, so logs and exception text never carry it; read Body when you need it.</summary>
        private static string Describe(string name, int status, HttpResponse response)
        {
            var requestId = Observe.RequestIdOf(response);
            return name + ": HTTP " + status + (requestId == null ? "" : " (request id " + requestId + ")");
        }

        public int Status { get; }

        /// <summary>The response body as JSON, or as a JSON string when it is not JSON.</summary>
        public Json Body { get; }

        public HttpResponse Response { get; }

        public string? RequestId { get; }

        /// <summary>True for 408, 429 and 5xx: sending the same request again may succeed.</summary>
        public bool Retryable => Status == RequestTimeout || Status == TooManyRequests || Status >= FirstServerError;
    }

    /// <summary>A call argument the SDK cannot send (a missing path parameter, a path parameter of "." or ".."), found before any request is made.</summary>
    public sealed class SdkArgumentException : SdkException
    {
        public SdkArgumentException(string message)
            : base(message)
        {
        }

        public override string Name => "ArgumentError";
    }

    /// <summary>A request that got no response; Reason is "timeout" or "network". A cancelled call is an OperationCanceledException instead.</summary>
    public sealed class TransportException : SdkException
    {
        public TransportException(string reason, Exception? cause)
            : base("TransportError: request failed: " + reason, cause)
        {
            Reason = reason;
        }

        public override string Name => "TransportError";

        public string Reason { get; }

        /// <summary>True for "network" and "timeout": sending the same request again may succeed.</summary>
        public bool Retryable => Reason == "network" || Reason == "timeout";
    }

    /// <summary>A JSON value that did not match the expected type, e.g. at "$.items[0].amount".</summary>
    public sealed class DecodeException : SdkException
    {
        public DecodeException(string path, string problem)
            : base(path + ": " + problem)
        {
            Path = path;
            Problem = problem;
        }

        public override string Name => "DecodeError";

        public string Path { get; }

        public string Problem { get; }
    }

    // @end
}
