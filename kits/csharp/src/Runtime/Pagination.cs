// sdkloom C# kit: iterating over every item of a paginated operation.

using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime
{
    // @block       pagination.iterate
    // @summary     Walks the pages of a paginated operation lazily as an IAsyncEnumerable: fetches a page when its items run out, asks for the next call's parameters (a Maybe without a value ends), and observes cancellation between pages.
    // @versions    >=3
    // @source      [1] https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.iasyncenumerable-1
    // @quote       [1] "Exposes an enumerator that provides asynchronous iteration over values of a specified type."
    // @retrieved   2026-12-05
    // @tests       tests/PaginationTests.cs
    // @requirement SDKL-PAGE-001

    /// <summary>Iteration over every item of a paginated operation.</summary>
    public static class Pages
    {
        /// <summary>
        /// Every item of every page, fetched one page at a time as the caller iterates:
        /// <c>await foreach (var item in client.ListPaymentsAllAsync(...))</c>.
        /// </summary>
        public static async IAsyncEnumerable<T> Iterate<TParams, TPage, T>(
            TParams first,
            Func<TParams, CancellationToken, Task<TPage>> fetch,
            Func<TPage, IReadOnlyList<T>> items,
            Func<TParams, TPage, IReadOnlyList<T>, Maybe<TParams>> next,
            [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            var current = new Maybe<TParams>(first);
            while (current.IsSet)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var page = await fetch(current.Value, cancellationToken).ConfigureAwait(false);
                var found = items(page);
                foreach (var item in found)
                {
                    yield return item;
                }

                current = next(current.Value, page, found);
            }
        }
    }

    // @end
}
