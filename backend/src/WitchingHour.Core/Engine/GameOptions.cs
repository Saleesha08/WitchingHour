namespace WitchingHour.Core.Engine;

public sealed class GameOptions
{
    public const string SectionName = "Game";

    public int WaitingMs { get; set; } = 2000;
    public int CountdownMs { get; set; } = 8000;
    public int CrashHoldMs { get; set; } = 1500;
    public int SettledMs { get; set; } = 3000;
    public int TickMs { get; set; } = 50;

    /// <summary>Clients interpolate between updates, so this can stay far below the frame rate.</summary>
    public int MultiplierBroadcastMs { get; set; } = 200;

    /// <summary>k in m(t) = e^(k*t), per second.</summary>
    public double GrowthRate { get; set; } = 0.12;

    public double HouseEdge { get; set; } = 0.03;
    public decimal MaxCrashPoint { get; set; } = 1000m;

    public decimal StartingBalance { get; set; } = 1000m;
    public decimal MinBet { get; set; } = 1m;
    public decimal MaxBet { get; set; } = 1000m;
    public decimal MinAutoCashOut { get; set; } = 1.01m;
    public decimal MaxAutoCashOut { get; set; } = 1000m;

    public int SessionIdleHours { get; set; } = 24;

    /// <summary>Exact outcomes for testing, used in order and then repeated. Refused outside Development.</summary>
    public List<decimal> ScriptedCrashPoints { get; set; } = [];

    /// <summary>Makes the sequence reproducible for testing. Refused outside Development.</summary>
    public int? Seed { get; set; }

    /// <summary>Returns the first problem with these values, or null if they are usable.</summary>
    public string? Validate()
    {
        if (WaitingMs < 0 || CountdownMs <= 0 || CrashHoldMs < 0 || SettledMs < 0) return "Phase durations must not be negative, and CountdownMs must be positive.";
        if (TickMs <= 0 || MultiplierBroadcastMs <= 0) return "TickMs and MultiplierBroadcastMs must be positive.";
        if (GrowthRate <= 0) return "GrowthRate must be positive.";
        if (HouseEdge is < 0 or >= 1) return "HouseEdge must be in the range 0 to 1.";
        if (MaxCrashPoint < 1) return "MaxCrashPoint must be at least 1.";
        if (MinBet <= 0 || MaxBet < MinBet) return "Bet limits are invalid.";
        if (MinAutoCashOut <= 1 || MaxAutoCashOut < MinAutoCashOut) return "Auto cash-out limits are invalid.";
        if (StartingBalance < 0) return "StartingBalance must not be negative.";
        if (ScriptedCrashPoints.Any(point => point < 1)) return "Scripted crash points must be at least 1.";
        return null;
    }
}
