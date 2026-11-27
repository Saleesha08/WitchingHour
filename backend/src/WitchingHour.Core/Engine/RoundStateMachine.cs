using WitchingHour.Core.Domain;

namespace WitchingHour.Core.Engine;

public static class RoundStateMachine
{
    public static bool CanTransition(RoundPhase from, RoundPhase to) => (from, to) switch
    {
        (RoundPhase.Waiting, RoundPhase.Countdown) => true,
        (RoundPhase.Countdown, RoundPhase.Running) => true,
        (RoundPhase.Running, RoundPhase.Crashed) => true,
        (RoundPhase.Crashed, RoundPhase.Settled) => true,
        (RoundPhase.Settled, RoundPhase.Waiting) => true,
        _ => false,
    };

    public static void EnsureCanTransition(RoundPhase from, RoundPhase to)
    {
        if (!CanTransition(from, to)) throw new InvalidOperationException($"Invalid round transition {from} -> {to}.");
    }
}
