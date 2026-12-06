using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime.Tests
{
    public static class PaginationTests
    {
        private static readonly Dictionary<string, (int[] Items, string? Next)> PagesByCursor = new Dictionary<string, (int[], string?)>
        {
            [""] = (new[] { 1, 2 }, "b"),
            ["b"] = (new int[0], "c"),
            ["c"] = (new[] { 3 }, null),
        };

        public static async Task YieldsEveryItemPageByPageUntilThereIsNoNextPage()
        {
            var fetched = new List<string>();
            var items = new List<int>();
            var pages = Pages.Iterate(
                "",
                (cursor, token) =>
                {
                    fetched.Add(cursor);
                    return Task.FromResult(PagesByCursor[cursor]);
                },
                page => page.Items,
                (cursor, page, found) => page.Next == null ? default : new Maybe<string>(page.Next));
            await foreach (var item in pages)
            {
                items.Add(item);
            }

            Check.Equal("1,2,3", string.Join(",", items));
            Check.Equal(",b,c", string.Join(",", fetched));
        }

        public static async Task FetchesLazilyAndEndsWithAnError()
        {
            var calls = 0;
            var pages = Pages.Iterate(
                1,
                (page, token) =>
                {
                    calls++;
                    return page == 2 ? Task.FromException<int[]>(new InvalidOperationException("page 2 failed")) : Task.FromResult(new[] { page });
                },
                page => page,
                (page, found, items) => new Maybe<int>(page + 1));
            Check.Equal(0, calls);
            var seen = new List<int>();
            var error = await Check.ThrowsAsync<InvalidOperationException>(async () =>
            {
                await foreach (var item in pages)
                {
                    seen.Add(item);
                }
            });

            Check.Equal("page 2 failed", error.Message);
            Check.Equal("1", string.Join(",", seen));
        }

        public static async Task CancellationStopsBetweenPages()
        {
            using var cancel = new CancellationTokenSource();
            var pages = Pages.Iterate(1, (page, token) => Task.FromResult(new[] { page }), page => page, (page, found, items) => new Maybe<int>(page + 1), cancel.Token);
            await Check.ThrowsAsync<OperationCanceledException>(async () =>
            {
                await foreach (var item in pages)
                {
                    if (item == 2)
                    {
                        cancel.Cancel();
                    }
                }
            });
        }

        public static void NextReadsRelNextAndResolveJoinsRelativeLinks()
        {
            Check.Equal("https://a.test/x?page=2&s=a,b", Links.Next("<https://a.test/x?page=2&s=a,b>; rel=\"next\", <https://a.test/x?page=9>; rel=\"last\""));
            Check.Equal("https://a.test/x?page=3", Links.Next("<https://a.test/x?page=1>; rel=\"prev first\", <https://a.test/x?page=3>; REL=\"Next last\""));
            Check.Equal("/x?page=4", Links.Next("</x?page=4>; title=more; rel=next"));
            Check.Equal<string?>(null, Links.Next("<https://a.test/x?page=1>; rel=\"prev\""));
            Check.Equal<string?>(null, Links.Next(null));
            Check.Equal("https://a.test/v1/x?page=2", Links.Resolve("https://a.test/v1/", "/v1/x?page=2"));
            Check.Equal("https://a.test/v1/x?page=2", Links.Resolve("https://a.test/v1", "x?page=2"));
            Check.Equal("https://b.test/y", Links.Resolve("https://a.test/v1", "https://b.test/y"));
            Check.Equal("https://b.test/y", Links.Resolve("https://a.test/v1", "//b.test/y"));
        }

        public static void ResolvePageRefusesAnotherOriginOrASchemeChangeUnlessAllowed()
        {
            Check.Equal("https://a.test/v2?page=2", Links.ResolvePage("https://a.test/v1", "/v2?page=2", Array.Empty<string>()));
            Check.Equal("https://a.test/v2?page=2", Links.ResolvePage("https://a.test/v1", "https://a.test/v2?page=2", Array.Empty<string>()));
            Check.Equal("https://a.test:443/v2", Links.ResolvePage("https://a.test:443/v1", "https://a.test:443/v2", Array.Empty<string>()));
            Check.Equal("https://b.test/y", Links.ResolvePage("https://a.test", "https://b.test/y", new[] { "https://b.test" }));
            Check.Throws<SdkArgumentException>(() => Links.ResolvePage("https://a.test", "https://b.test/y", Array.Empty<string>()));
            Check.Throws<SdkArgumentException>(() => Links.ResolvePage("https://a.test", "http://a.test/y", Array.Empty<string>()));
            Check.Throws<SdkArgumentException>(() => Links.ResolvePage("https://a.test", "mailto:someone@example.com", Array.Empty<string>()));
        }
    }
}
