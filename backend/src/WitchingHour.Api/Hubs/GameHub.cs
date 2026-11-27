using Microsoft.AspNetCore.SignalR;
using WitchingHour.Api.Security;

namespace WitchingHour.Api.Hubs;

/// <summary>
/// Server-to-client only. Bets and cash-outs go through the REST API, where they are validated, so
/// this hub deliberately exposes no methods. Anonymous connections may watch the game; a connection
/// with a session token also joins a private group that receives its balance updates.
/// </summary>
public sealed class GameHub : Hub
{
    public static string PlayerGroup(Guid sessionId) => $"player:{sessionId}";

    public override async Task OnConnectedAsync()
    {
        if (Context.User?.SessionId() is { } sessionId)
        {
            await Groups.AddToGroupAsync(Context.ConnectionId, PlayerGroup(sessionId));
        }
        await base.OnConnectedAsync();
    }
}
