using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Threading.Tasks;

namespace Sdkloom.Runtime.Tests
{
    /// <summary>A transport that answers from a function of the request and its 1-based call number, and records every request.</summary>
    internal sealed class ScriptedTransport : ITransport
    {
        private readonly Func<HttpRequest, int, HttpResponse> _answer;
        private readonly List<HttpRequest> _calls = new List<HttpRequest>();

        public ScriptedTransport(Func<HttpRequest, int, HttpResponse> answer)
        {
            _answer = answer;
        }

        public IReadOnlyList<HttpRequest> Calls
        {
            get
            {
                lock (_calls)
                {
                    return _calls.ToArray();
                }
            }
        }

        /// <summary>A response with the given headers (name, value, name, value, ...) and a small JSON body.</summary>
        public static HttpResponse Reply(int status, params string[] headers) =>
            new HttpResponse(
                status,
                Enumerable.Range(0, headers.Length / 2).Select(index => new KeyValuePair<string, string>(headers[index * 2], headers[(index * 2) + 1])).ToList(),
                Encoding.UTF8.GetBytes("{}"));

        public Task<HttpResponse> Send(HttpRequest request, SendOptions options)
        {
            int number;
            lock (_calls)
            {
                _calls.Add(request);
                number = _calls.Count;
            }

            try
            {
                return Task.FromResult(_answer(request, number));
            }
            catch (Exception error)
            {
                return Task.FromException<HttpResponse>(error);
            }
        }
    }
}
