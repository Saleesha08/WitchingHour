namespace WitchingHour.Core.Engine;

public static class CrashMath
{
    public static double MultiplierAt(TimeSpan elapsed, double growthRate) =>
        Math.Exp(growthRate * Math.Max(0, elapsed.TotalSeconds));

    public static TimeSpan TimeToReach(decimal multiplier, double growthRate) =>
        TimeSpan.FromSeconds(Math.Log((double)Math.Max(1m, multiplier)) / growthRate);

    /// <summary>The epsilon stops a value like 1.9999999999 displaying and paying as 1.99.</summary>
    public static decimal FloorTwoPlaces(double value) =>
        Math.Floor((decimal)value * 100m + 0.0000001m) / 100m;

    /// <summary>Stake x multiplier, rounded down to a whole cent.</summary>
    public static decimal Payout(decimal stake, decimal multiplier) =>
        Math.Floor(stake * multiplier * 100m) / 100m;

    /// <summary>P(crash >= x) = (1 - edge) / x, floored to 2dp and clamped. Uniform is in [0, 1).</summary>
    public static decimal CrashPointFromUniform(double uniform, double houseEdge, decimal max)
    {
        var raw = Math.Floor(100d * (1d - houseEdge) / (1d - uniform)) / 100d;
        return raw >= (double)max ? max : Math.Max(1m, Math.Round((decimal)raw, 2));
    }
}
