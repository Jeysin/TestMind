namespace TestMind.WindowsAgent;

public sealed class AgentLocator
{
    public string Strategy { get; set; } = "";
    public string? Role { get; set; }
    public string? Name { get; set; }
    public string? Value { get; set; }
    public bool? Exact { get; set; }
}

public sealed class StartSessionRequest
{
    public string AppPath { get; set; } = "";
    public string[]? Args { get; set; }
    public string? WorkingDirectory { get; set; }
    public Dictionary<string, string>? Env { get; set; }
    public int? TimeoutMs { get; set; }
}

public sealed class WindowInfo
{
    public string Title { get; set; } = "";
    public string? AutomationId { get; set; }
    public string? Handle { get; set; }
    public bool IsMain { get; set; }
}

public sealed class SessionInfo
{
    public string SessionId { get; set; } = "";
    public int ProcessId { get; set; }
    public string WindowTitle { get; set; } = "";
    public List<WindowInfo> Windows { get; set; } = new();
}

public sealed class ResolveRequest
{
    public AgentLocator Locator { get; set; } = new();
    public string Action { get; set; } = "click";
    public int? TimeoutMs { get; set; }
}

public sealed class ElementSummary
{
    public string? Role { get; set; }
    public string? Name { get; set; }
    public string? AutomationId { get; set; }
    public string? Value { get; set; }
    public bool Enabled { get; set; }
    public bool Visible { get; set; }
}

public sealed class ResolveResponse
{
    public int Count { get; set; }
    public bool Unique { get; set; }
    public bool Visible { get; set; }
    public bool Enabled { get; set; }
    public bool Actionable { get; set; }
    public string? Error { get; set; }
    public ElementSummary? Element { get; set; }
}

public sealed class ActionRequest
{
    public AgentLocator Locator { get; set; } = new();
    public string Action { get; set; } = "click";
    public string? Value { get; set; }
    public int? TimeoutMs { get; set; }
}

public sealed class Verification
{
    public bool Unique { get; set; }
    public bool Visible { get; set; }
    public bool Actionable { get; set; }
    public bool ActionSucceeded { get; set; }
}

public sealed class ActionResponse
{
    public bool Ok { get; set; }
    public string? Error { get; set; }
    public string? Actual { get; set; }
    public Verification? Verification { get; set; }
}

public sealed class AssertRequest
{
    public AgentLocator Locator { get; set; } = new();
    public string Action { get; set; } = "assertVisible";
    public string? Expected { get; set; }
    public string? Match { get; set; }
    public int? TimeoutMs { get; set; }
}

public sealed class AssertResponse
{
    public bool Ok { get; set; }
    public bool Resolved { get; set; }
    public string? Stage { get; set; }
    public string? Actual { get; set; }
    public string? Error { get; set; }
    public Verification? Verification { get; set; }
}

public sealed class BoundsInfo
{
    public double X { get; set; }
    public double Y { get; set; }
    public double Width { get; set; }
    public double Height { get; set; }
}

public sealed class TreeNode
{
    public string ControlType { get; set; } = "";
    public string? Name { get; set; }
    public string? AutomationId { get; set; }
    public string? Value { get; set; }
    public bool? IsPassword { get; set; }
    public bool? Enabled { get; set; }
    public bool? Visible { get; set; }
    public bool? Focused { get; set; }
    public bool? Checked { get; set; }
    public bool? Selected { get; set; }
    public BoundsInfo? Bounds { get; set; }
    public List<TreeNode>? Children { get; set; }
}

public sealed class SnapshotResponse
{
    public string WindowTitle { get; set; } = "";
    public List<WindowInfo> Windows { get; set; } = new();
    public List<TreeNode> Nodes { get; set; } = new();
}

public sealed class WindowRequest
{
    public string Title { get; set; } = "";
    public int? TimeoutMs { get; set; }
}

public sealed class WindowResponse
{
    public string WindowTitle { get; set; } = "";
    public List<WindowInfo> Windows { get; set; } = new();
}
