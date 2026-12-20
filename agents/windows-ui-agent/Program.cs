using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using TestMind.WindowsAgent;

var token = Environment.GetEnvironmentVariable("WINDOWS_AGENT_TOKEN") ?? "";
var urls = Environment.GetEnvironmentVariable("WINDOWS_AGENT_URLS") ?? "http://127.0.0.1:8765";
var allowedDirsRaw = Environment.GetEnvironmentVariable("WINDOWS_AGENT_ALLOWED_DIRS") ?? "";
for (var index = 0; index < args.Length; index += 1)
{
    if (args[index] == "--token" && index + 1 < args.Length) token = args[index + 1];
    if (args[index] == "--urls" && index + 1 < args.Length) urls = args[index + 1];
    if (args[index] == "--allowed-dirs" && index + 1 < args.Length) allowedDirsRaw = args[index + 1];
}
var allowedDirs = allowedDirsRaw
    .Split(new[] { ';', ',' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
var tokenBytes = Encoding.UTF8.GetBytes(token);

var builder = WebApplication.CreateBuilder(args);
builder.WebHost.UseUrls(urls);
builder.Logging.ClearProviders();
builder.Logging.AddSimpleConsole(options =>
{
    options.SingleLine = true;
    options.TimestampFormat = "HH:mm:ss ";
});
builder.Logging.AddFilter("Microsoft.AspNetCore", LogLevel.Warning);
builder.Logging.AddFilter("Microsoft.Hosting.Lifetime", LogLevel.Information);
builder.Services.AddSingleton(new AgentStore(allowedDirs));

var app = builder.Build();

bool IsAuthorized(HttpContext context)
{
    if (tokenBytes.Length == 0) return true;
    if (!context.Request.Headers.TryGetValue("x-agent-token", out var values)) return false;
    var provided = Encoding.UTF8.GetBytes(values.ToString());
    if (provided.Length != tokenBytes.Length) return false;
    return CryptographicOperations.FixedTimeEquals(provided, tokenBytes);
}

app.Use(async (context, next) =>
{
    if (!context.Request.Path.Equals("/health") && !IsAuthorized(context))
    {
        context.Response.StatusCode = StatusCodes.Status401Unauthorized;
        await context.Response.WriteAsJsonAsync(new { error = "Unauthorized" });
        return;
    }
    try
    {
        await next();
    }
    catch (KeyNotFoundException error)
    {
        context.Response.StatusCode = StatusCodes.Status404NotFound;
        await context.Response.WriteAsJsonAsync(new { error = error.Message });
    }
    catch (ArgumentException error)
    {
        context.Response.StatusCode = StatusCodes.Status400BadRequest;
        await context.Response.WriteAsJsonAsync(new { error = error.Message });
    }
    catch (InvalidOperationException error)
    {
        context.Response.StatusCode = StatusCodes.Status400BadRequest;
        await context.Response.WriteAsJsonAsync(new { error = error.Message });
    }
    catch (TimeoutException error)
    {
        context.Response.StatusCode = StatusCodes.Status408RequestTimeout;
        await context.Response.WriteAsJsonAsync(new { error = error.Message });
    }
    catch (Exception error)
    {
        context.Response.StatusCode = StatusCodes.Status500InternalServerError;
        await context.Response.WriteAsJsonAsync(new { error = error.Message });
    }
});

app.MapGet("/health", () => Results.Json(new
{
    status = "ok",
    engine = "flaui-uia3",
    version = "0.1.0",
    authRequired = tokenBytes.Length > 0,
}));

app.MapPost("/sessions", (StartSessionRequest request, AgentStore store) =>
{
    var session = store.Start(request);
    return Results.Json(new SessionInfo
    {
        SessionId = session.Id,
        ProcessId = session.Process.Id,
        WindowTitle = session.WindowTitle,
        Windows = session.Windows,
    });
});

app.MapGet("/sessions/{id}/snapshot", (string id, AgentStore store) =>
    Results.Json(store.Get(id).Snapshot()));

app.MapPost("/sessions/{id}/resolve", (string id, ResolveRequest request, AgentStore store) =>
    Results.Json(store.Get(id).Resolve(request.Locator, request.Action)));

app.MapPost("/sessions/{id}/action", (string id, ActionRequest request, AgentStore store) =>
    Results.Json(store.Get(id).PerformAction(request)));

app.MapPost("/sessions/{id}/assert", (string id, AssertRequest request, AgentStore store) =>
    Results.Json(store.Get(id).Assert(request)));

app.MapGet("/sessions/{id}/screenshot", (string id, AgentStore store) =>
    Results.Bytes(store.Get(id).CaptureScreenshot(), "image/png"));

app.MapGet("/sessions/{id}/window", (string id, AgentStore store) =>
    Results.Json(store.Get(id).GetWindowResponse()));

app.MapPost("/sessions/{id}/window", (string id, WindowRequest request, AgentStore store) =>
{
    var session = store.Get(id);
    var timeoutMs = request.TimeoutMs ?? 10000;
    if (!session.FocusWindow(request.Title, timeoutMs))
    {
        throw new KeyNotFoundException($"未找到窗口：{request.Title}");
    }
    return Results.Json(session.GetWindowResponse());
});

app.MapDelete("/sessions/{id}", (string id, AgentStore store) =>
{
    store.Remove(id);
    return Results.Json(new { ok = true });
});

app.Lifetime.ApplicationStopping.Register(store => ((AgentStore)store!).DisposeAll(), app.Services.GetRequiredService<AgentStore>());

app.Logger.LogInformation(
    "TestMind Windows UI Agent listening on {Urls} (engine=flaui-uia3, authRequired={AuthRequired})",
    urls,
    tokenBytes.Length > 0);

app.Run();

public sealed class AgentStore
{
    private readonly ConcurrentDictionary<string, DesktopSession> _sessions = new();
    private readonly string[] _allowedDirectories;

    public AgentStore(string[] allowedDirectories)
    {
        _allowedDirectories = allowedDirectories;
    }

    public DesktopSession Start(StartSessionRequest request)
    {
        var session = DesktopSession.Start(request, _allowedDirectories);
        _sessions[session.Id] = session;
        return session;
    }

    public DesktopSession Get(string id)
    {
        if (!_sessions.TryGetValue(id, out var session))
        {
            throw new KeyNotFoundException($"会话不存在：{id}");
        }
        return session;
    }

    public void Remove(string id)
    {
        if (_sessions.TryRemove(id, out var session))
        {
            session.Dispose();
        }
    }

    public void DisposeAll()
    {
        foreach (var key in _sessions.Keys.ToArray())
        {
            Remove(key);
        }
    }
}
