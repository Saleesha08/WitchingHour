using System.Security.Cryptography;
using WitchingHour.Api.Dtos;
using WitchingHour.Api.Security;
using WitchingHour.Core.Abstractions;
using WitchingHour.Core.Domain;
using WitchingHour.Core.Engine;

namespace WitchingHour.Api.Services;

public sealed class DemoSessionService(ISessionRepository sessions, GameOptions options, TimeProvider time, ILogger<DemoSessionService> logger)
{
    public DemoSessionDto Create()
    {
        var token = SessionTokens.Generate();
        var now = time.GetUtcNow();
        var session = new PlayerSession
        {
            Id = Guid.NewGuid(),
            TokenHash = SessionTokens.Hash(token),
            // A public handle with no link to the session id or any personal data.
            PlayerTag = $"Witch-{Convert.ToHexString(RandomNumberGenerator.GetBytes(3))}",
            CreatedAt = now,
            LastSeenAt = now,
            Balance = options.StartingBalance,
        };
        sessions.Add(session);
        logger.LogInformation("AUDIT DemoSessionCreated player={PlayerTag}", session.PlayerTag);
        return new DemoSessionDto(token, session.PlayerTag, session.Balance);
    }
}
