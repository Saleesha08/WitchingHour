using System.Security.Cryptography;
using WitchingHour.Core.Abstractions;

namespace WitchingHour.Core.Engine;

/// <summary>The default: a cryptographic RNG. This is not a certified game mathematics model.</summary>
public sealed class SecureCrashPointProvider(GameOptions options) : ICrashPointProvider
{
    public decimal Next()
    {
        var uniform = RandomNumberGenerator.GetInt32(int.MaxValue) / (double)int.MaxValue;
        return CrashMath.CrashPointFromUniform(uniform, options.HouseEdge, options.MaxCrashPoint);
    }
}

/// <summary>Reproducible sequence for testing.</summary>
public sealed class SeededCrashPointProvider(int seed, GameOptions options) : ICrashPointProvider
{
    private readonly Random _random = new(seed);

    public decimal Next() => CrashMath.CrashPointFromUniform(_random.NextDouble(), options.HouseEdge, options.MaxCrashPoint);
}

/// <summary>Exact outcomes for testing, repeated in order.</summary>
public sealed class ScriptedCrashPointProvider : ICrashPointProvider
{
    private readonly IReadOnlyList<decimal> _points;
    private int _index;

    public ScriptedCrashPointProvider(IReadOnlyList<decimal> points)
    {
        if (points.Count == 0) throw new ArgumentException("At least one crash point is required.", nameof(points));
        _points = points;
    }

    public decimal Next() => _points[_index++ % _points.Count];
}
