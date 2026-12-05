// Runs every public static method of the *Tests classes; prints "ok" or "FAIL" per test and exits 1 on any failure.

using System;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;

namespace Sdkloom.Runtime.Tests
{
    public static class TestRunner
    {
        public static async Task<int> Main()
        {
            var tests = typeof(TestRunner).Assembly.GetTypes()
                .Where(type => type.Name.EndsWith("Tests", StringComparison.Ordinal))
                .OrderBy(type => type.Name, StringComparer.Ordinal)
                .SelectMany(type => type.GetMethods(BindingFlags.Public | BindingFlags.Static).Where(method => method.GetParameters().Length == 0).OrderBy(method => method.Name, StringComparer.Ordinal));
            var failed = 0;
            var count = 0;
            foreach (var test in tests)
            {
                count++;
                try
                {
                    if (test.Invoke(null, null) is Task task)
                    {
                        await task.ConfigureAwait(false);
                    }

                    Console.WriteLine("ok " + test.DeclaringType!.Name + "." + test.Name);
                }
                catch (Exception error)
                {
                    failed++;
                    var cause = error is TargetInvocationException { InnerException: { } inner } ? inner : error;
                    Console.WriteLine("FAIL " + test.DeclaringType!.Name + "." + test.Name + ": " + cause);
                }
            }

            Console.WriteLine(failed == 0 ? "Ran " + count + " tests\nOK" : failed + " of " + count + " tests failed");
            return failed == 0 ? 0 : 1;
        }
    }

    public static class Check
    {
        public static void Equal<T>(T expected, T actual, string what = "")
        {
            if (!Equals(expected, actual))
            {
                throw new Exception("expected " + expected + ", got " + actual + (what.Length > 0 ? " (" + what + ")" : ""));
            }
        }

        public static void True(bool condition, string what)
        {
            if (!condition)
            {
                throw new Exception("not true: " + what);
            }
        }

        public static TError Throws<TError>(Action action)
            where TError : Exception
        {
            try
            {
                action();
            }
            catch (TError error)
            {
                return error;
            }

            throw new Exception("expected " + typeof(TError).Name);
        }

        public static async Task<TError> ThrowsAsync<TError>(Func<Task> action)
            where TError : Exception
        {
            try
            {
                await action().ConfigureAwait(false);
            }
            catch (TError error)
            {
                return error;
            }

            throw new Exception("expected " + typeof(TError).Name);
        }
    }
}
