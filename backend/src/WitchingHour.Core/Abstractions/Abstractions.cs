using WitchingHour.Core.Domain;

namespace WitchingHour.Core.Abstractions;

/// <summary>
/// Demo sessions and their balances. In-memory today. A real-money deployment must replace this
/// with a database-backed wallet ledger and transactional updates.
/// </summary>
public interface ISessionRepository
{
    void Add(PlayerSession session);
    PlayerSession? FindById(Guid sessionId);
    PlayerSession? FindByTokenHash(string tokenHash);
}

/// <summary>Finished rounds and their bets. In-memory today; the seam for persistent records.</summary>
public interface IGameRecordRepository
{
    void AddRound(RoundRecord round);
    IReadOnlyList<RoundRecord> GetRecentRounds(int limit);
    RoundRecord? FindRound(long roundId);
    IReadOnlyList<BetView> GetPlayerBets(Guid sessionId, int limit);
    IReadOnlyList<BetView> GetTopPayouts(int limit);
}

/// <summary>
/// Receives events while the engine holds its lock, which is what keeps them in order.
/// Implementations must not block.
/// </summary>
public interface IGameEventSink
{
    void Publish(GameEvent gameEvent);
}

public interface ICrashPointProvider
{
    decimal Next();
}
