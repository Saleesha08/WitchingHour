using System.Collections.Concurrent;
using WitchingHour.Core.Abstractions;
using WitchingHour.Core.Domain;

namespace WitchingHour.Api.Data;

/// <summary>Sessions are forgotten on restart, and after they sit idle past the configured limit.</summary>
public sealed class InMemorySessionRepository(TimeProvider time, TimeSpan idleLimit) : ISessionRepository
{
    private readonly ConcurrentDictionary<Guid, PlayerSession> _byId = new();
    private readonly ConcurrentDictionary<string, PlayerSession> _byTokenHash = new();

    public void Add(PlayerSession session)
    {
        RemoveIdleSessions();
        _byId[session.Id] = session;
        _byTokenHash[session.TokenHash] = session;
    }

    public PlayerSession? FindById(Guid sessionId) => _byId.GetValueOrDefault(sessionId);

    public PlayerSession? FindByTokenHash(string tokenHash)
    {
        var session = _byTokenHash.GetValueOrDefault(tokenHash);
        if (session is not null) session.LastSeenAt = time.GetUtcNow();
        return session;
    }

    private void RemoveIdleSessions()
    {
        var cutoff = time.GetUtcNow() - idleLimit;
        foreach (var session in _byId.Values.Where(session => session.LastSeenAt < cutoff))
        {
            _byId.TryRemove(session.Id, out _);
            _byTokenHash.TryRemove(session.TokenHash, out _);
        }
    }
}

/// <summary>Keeps a bounded window of finished rounds. The swap point for SQL Server later.</summary>
public sealed class InMemoryGameRecordRepository : IGameRecordRepository
{
    private const int MaxRounds = 2000;

    private readonly object _gate = new();
    private readonly LinkedList<RoundRecord> _rounds = new();

    public void AddRound(RoundRecord round)
    {
        lock (_gate)
        {
            _rounds.AddFirst(round);
            if (_rounds.Count > MaxRounds) _rounds.RemoveLast();
        }
    }

    public IReadOnlyList<RoundRecord> GetRecentRounds(int limit)
    {
        lock (_gate)
        {
            return _rounds.Take(limit).ToList();
        }
    }

    public RoundRecord? FindRound(long roundId)
    {
        lock (_gate)
        {
            return _rounds.FirstOrDefault(round => round.RoundId == roundId);
        }
    }

    public IReadOnlyList<BetView> GetPlayerBets(Guid sessionId, int limit)
    {
        lock (_gate)
        {
            return _rounds
                .SelectMany(round => round.Bets)
                .Where(settled => settled.SessionId == sessionId)
                .Select(settled => settled.Bet)
                .Take(limit)
                .ToList();
        }
    }

    public IReadOnlyList<BetView> GetTopPayouts(int limit)
    {
        lock (_gate)
        {
            return _rounds
                .SelectMany(round => round.Bets)
                .Where(settled => settled.Bet.Status == BetStatus.CashedOut)
                .Select(settled => settled.Bet)
                .OrderByDescending(bet => bet.Payout)
                .Take(limit)
                .ToList();
        }
    }
}
