using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Conditions;
using FlaUI.Core.Definitions;
using FlaUI.Core.Input;
using FlaUI.Core.WindowsAPI;
using FlaUI.UIA3;

namespace TestMind.WindowsAgent;

/// <summary>
/// Wraps a launched desktop application, its UIA3 automation tree and current window.
/// Exposes control-tree snapshot, element resolution, actions, assertions and screenshots
/// used by the TestMind desktop runner through the local HTTP protocol.
/// </summary>
public sealed class DesktopSession : IDisposable
{
    private const int MaxSnapshotNodes = 1500;
    private const int MaxSnapshotDepth = 8;
    private const int MaxSearchElements = 5000;

    private readonly UIA3Automation _automation;
    private readonly List<(WindowInfo Info, AutomationElement Element)> _windows = new();
    private AutomationElement? _currentWindow;
    private bool _disposed;

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    public string Id { get; } = Guid.NewGuid().ToString();
    public Process Process { get; }
    public string WindowTitle { get; private set; } = "";
    public List<WindowInfo> Windows => _windows.Select(item => item.Info).ToList();

    private DesktopSession(Process process)
    {
        Process = process;
        _automation = new UIA3Automation();
    }

    public static DesktopSession Start(
        StartSessionRequest request,
        string[] allowedDirectories,
        int defaultTimeoutMs = 30000)
    {
        if (string.IsNullOrWhiteSpace(request.AppPath))
        {
            throw new ArgumentException("appPath is required");
        }
        var fullPath = Path.GetFullPath(request.AppPath);
        if (!File.Exists(fullPath))
        {
            throw new ArgumentException($"应用不存在：{fullPath}");
        }
        if (allowedDirectories.Length > 0)
        {
            var allowed = allowedDirectories.Any(dir =>
                fullPath.StartsWith(
                    Path.GetFullPath(dir).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar,
                    StringComparison.OrdinalIgnoreCase));
            if (!allowed)
            {
                throw new ArgumentException($"应用路径不在允许的目录范围内：{fullPath}");
            }
        }

        var startInfo = new ProcessStartInfo
        {
            FileName = fullPath,
            UseShellExecute = false,
            WorkingDirectory = string.IsNullOrWhiteSpace(request.WorkingDirectory)
                ? Path.GetDirectoryName(fullPath) ?? Environment.CurrentDirectory
                : request.WorkingDirectory!,
            Arguments = string.Join(" ", (request.Args ?? Array.Empty<string>()).Select(QuoteArgument)),
        };
        if (request.Env is not null)
        {
            foreach (var pair in request.Env)
            {
                startInfo.Environment[pair.Key] = pair.Value;
            }
        }
        var process = Process.Start(startInfo);
        if (process is null)
        {
            throw new InvalidOperationException("无法启动桌面应用");
        }
        var session = new DesktopSession(process);
        try
        {
            var timeoutMs = Math.Clamp(request.TimeoutMs ?? defaultTimeoutMs, 1000, 120000);
            var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
            while (DateTime.UtcNow < deadline)
            {
                if (process.HasExited)
                {
                    throw new InvalidOperationException(
                        $"应用启动后立即退出（退出码 {process.ExitCode}）");
                }
                session.RefreshWindows();
                if (session._windows.Count > 0 && session._currentWindow is not null)
                {
                    return session;
                }
                Thread.Sleep(150);
            }
            throw new TimeoutException($"等待应用窗口超时（{timeoutMs}ms）");
        }
        catch
        {
            session.Dispose();
            throw;
        }
    }

    private static string QuoteArgument(string arg)
    {
        if (arg.Length > 0 && !arg.Any(char.IsWhiteSpace) && !arg.Contains('"'))
        {
            return arg;
        }
        return "\"" + arg.Replace("\"", "\\\"") + "\"";
    }

    public void RefreshWindows()
    {
        try
        {
            var processId = Process.Id;
            var mainHandle = Process.MainWindowHandle;
            var handles = new List<IntPtr>();
            EnumWindows((hWnd, _) =>
            {
                try
                {
                    GetWindowThreadProcessId(hWnd, out var ownerPid);
                    if (ownerPid == processId && IsWindowVisible(hWnd))
                    {
                        handles.Add(hWnd);
                    }
                }
                catch
                {
                    // ignore enumeration errors
                }
                return true;
            }, IntPtr.Zero);

            var fresh = new List<(WindowInfo, AutomationElement)>();
            foreach (var handle in handles)
            {
                try
                {
                    var element = _automation.FromHandle(handle);
                    if (element is null) continue;
                    var title = SafeName(element);
                    var info = new WindowInfo
                    {
                        Title = title,
                        AutomationId = SafeAutomationId(element),
                        Handle = handle.ToString(),
                        IsMain = mainHandle != IntPtr.Zero && handle == mainHandle,
                    };
                    fresh.Add((info, element));
                }
                catch
                {
                    // window may have closed during enumeration
                }
            }
            if (fresh.Count == 0)
            {
                // fallback to UIA desktop children (e.g. windows without a visible HWND flag yet)
                var desktop = _automation.GetDesktop();
                var condition = _automation.ConditionFactory.ByProcessId(Process.Id);
                foreach (var child in desktop.FindAllChildren(condition))
                {
                    try
                    {
                        if (child.ControlType != ControlType.Window) continue;
                        var handle = GetHandle(child);
                        fresh.Add((
                            new WindowInfo
                            {
                                Title = SafeName(child),
                                AutomationId = SafeAutomationId(child),
                                Handle = handle.ToString(),
                                IsMain = mainHandle != IntPtr.Zero && handle == mainHandle,
                            },
                            child));
                    }
                    catch
                    {
                        // ignore
                    }
                }
            }
            if (fresh.Count > 0)
            {
                _windows.Clear();
                _windows.AddRange(fresh);
                if (!_windows.Any(item => item.Info.IsMain))
                {
                    _windows[0].Info.IsMain = true;
                }
                if (_currentWindow is null || !_windows.Any(item => SafeEquals(item.Element, _currentWindow)))
                {
                    _currentWindow = (_windows.FirstOrDefault(item => item.Info.IsMain).Element
                        ?? _windows[0].Element);
                }
                WindowTitle = SafeName(_currentWindow);
            }
        }
        catch
        {
            // process may have exited; keep last known state
        }
    }

    private static bool SafeEquals(AutomationElement left, AutomationElement right)
    {
        try
        {
            return left.Equals(right);
        }
        catch
        {
            return false;
        }
    }

    public bool FocusWindow(string title, int timeoutMs)
    {
        var deadline = DateTime.UtcNow.AddMilliseconds(Math.Clamp(timeoutMs, 500, 120000));
        while (true)
        {
            RefreshWindows();
            var normalized = NormalizeText(title);
            var match = _windows.FirstOrDefault(item =>
                string.IsNullOrWhiteSpace(title) ||
                title == "*" ||
                NormalizeText(item.Info.Title).Contains(normalized) ||
                NormalizeText(item.Info.Title) == normalized);
            if (match.Element is not null)
            {
                _currentWindow = match.Element;
                WindowTitle = match.Info.Title;
                try
                {
                    match.Element.SetForeground();
                }
                catch
                {
                    // best-effort focus
                }
                try
                {
                    if (IntPtr.TryParse(match.Info.Handle, out var handle) && handle != IntPtr.Zero)
                    {
                        SetForegroundWindow(handle);
                    }
                }
                catch
                {
                    // ignore
                }
                return true;
            }
            if (DateTime.UtcNow >= deadline) return false;
            Thread.Sleep(150);
        }
    }

    private AutomationElement RequireWindow()
    {
        if (_currentWindow is null || _windows.Count == 0)
        {
            RefreshWindows();
        }
        if (_currentWindow is null)
        {
            throw new InvalidOperationException("当前没有可用窗口");
        }
        return _currentWindow;
    }

    // ---------- Element helpers ----------

    private static string NormalizeText(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return "";
        return string.Join(" ", value.Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries))
            .ToLowerInvariant();
    }

    private static string SafeName(AutomationElement element)
    {
        try
        {
            return (element.Name ?? "").Trim();
        }
        catch
        {
            return "";
        }
    }

    private static string SafeAutomationId(AutomationElement element)
    {
        try
        {
            return (element.AutomationId ?? "").Trim();
        }
        catch
        {
            return "";
        }
    }

    private static string SafeControlType(AutomationElement element)
    {
        try
        {
            return element.ControlType.ToString();
        }
        catch
        {
            return "Custom";
        }
    }

    private static bool SafeEnabled(AutomationElement element)
    {
        try
        {
            return element.IsEnabled;
        }
        catch
        {
            return false;
        }
    }

    private static bool SafeVisible(AutomationElement element)
    {
        try
        {
            if (element.IsOffscreen) return false;
            var rect = element.BoundingRectangle;
            if (rect.Width <= 0 || rect.Height <= 0) return false;
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static bool SafeIsPassword(AutomationElement element)
    {
        try
        {
            return element.Properties.IsPassword.ValueOrDefault;
        }
        catch
        {
            return false;
        }
    }

    private static bool SafeHasFocus(AutomationElement element)
    {
        try
        {
            return element.Properties.HasKeyboardFocus.ValueOrDefault;
        }
        catch
        {
            return false;
        }
    }

    private static IntPtr GetHandle(AutomationElement element)
    {
        try
        {
            return element.Properties.NativeWindowHandle.ValueOrDefault;
        }
        catch
        {
            return IntPtr.Zero;
        }
    }

    private static string SafeValue(AutomationElement element)
    {
        try
        {
            if (element.Patterns.Value.IsSupported)
            {
                return element.Patterns.Value.Pattern.Value.ValueOrDefault ?? "";
            }
        }
        catch
        {
            // fall through
        }
        try
        {
            if (element.Patterns.Text.IsSupported)
            {
                return element.Patterns.Text.Pattern.DocumentRange.GetText(-1)?.Trim() ?? "";
            }
        }
        catch
        {
            // fall through
        }
        return "";
    }

    private static string DescribeLocator(AgentLocator locator)
    {
        return locator.Strategy switch
        {
            "role" => $"role={locator.Role ?? "?"}[name=\"{locator.Name ?? ""}\"]",
            "automationId" => $"automationId=\"{locator.Value ?? locator.Name ?? ""}\"",
            "name" => $"name=\"{locator.Value ?? locator.Name ?? ""}\"",
            _ => $"{locator.Strategy}=\"{locator.Value ?? locator.Name ?? ""}\"",
        };
    }

    private static bool TextMatches(string actual, string expected, bool exact)
    {
        var left = NormalizeText(actual);
        var right = NormalizeText(expected);
        return exact ? left == right : left.Contains(right);
    }

    private static string NormalizeRole(string? role)
    {
        var raw = (role ?? "").Trim().ToLowerInvariant();
        if (raw.Contains('.')) raw = raw[(raw.LastIndexOf('.') + 1)..];
        return raw;
    }

    private static bool MatchesLocator(AutomationElement element, AgentLocator locator)
    {
        var exact = locator.Exact ?? true;
        switch (locator.Strategy)
        {
            case "role":
            {
                if (NormalizeRole(SafeControlType(element)) != NormalizeRole(locator.Role)) return false;
                if (!string.IsNullOrEmpty(locator.Name))
                {
                    return TextMatches(SafeName(element), locator.Name!, exact);
                }
                return true;
            }
            case "name":
                return TextMatches(SafeName(element), locator.Value ?? locator.Name ?? "", exact);
            case "automationId":
                return TextMatches(
                    SafeAutomationId(element),
                    locator.Value ?? locator.Name ?? "",
                    exact);
            case "text":
                return NormalizeText(SafeName(element)).Contains(
                    NormalizeText(locator.Value ?? locator.Name ?? ""));
            default:
                return false;
        }
    }

    private List<AutomationElement> FlattenElements(AutomationElement root)
    {
        var result = new List<AutomationElement>();
        var queue = new Queue<(AutomationElement Element, int Depth)>();
        queue.Enqueue((root, 0));
        while (queue.Count > 0 && result.Count < MaxSearchElements)
        {
            var (element, depth) = queue.Dequeue();
            result.Add(element);
            if (depth >= 12) continue;
            try
            {
                foreach (var child in element.FindAllChildren())
                {
                    queue.Enqueue((child, depth + 1));
                }
            }
            catch
            {
                // skip inaccessible subtree
            }
        }
        return result;
    }

    private List<AutomationElement> FindMatches(AgentLocator locator)
    {
        var window = RequireWindow();
        var all = FlattenElements(window);
        return all.Where(element => MatchesLocator(element, locator)).ToList();
    }

    private static bool IsActionable(AutomationElement element, string action, bool visible, bool enabled)
    {
        if (!visible) return false;
        if (action.StartsWith("assert", StringComparison.OrdinalIgnoreCase)) return true;
        if (!enabled) return false;
        var role = NormalizeRole(SafeControlType(element));
        switch (action)
        {
            case "fill":
                try
                {
                    return element.Patterns.Value.IsSupported
                        || role is "edit" or "combobox" or "document" or "spinner";
                }
                catch
                {
                    return false;
                }
            case "click":
            case "check":
            case "uncheck":
            case "hover":
            case "waitFor":
            case "select":
            case "press":
                return true;
            default:
                return true;
        }
    }

    // ---------- Resolve / Action / Assert ----------

    public ResolveResponse Resolve(AgentLocator locator, string action)
    {
        List<AutomationElement> matches;
        try
        {
            matches = FindMatches(locator);
        }
        catch (Exception ex)
        {
            return new ResolveResponse { Error = ex.Message };
        }
        if (matches.Count == 0)
        {
            return new ResolveResponse
            {
                Count = 0,
                Error = $"未找到元素：{DescribeLocator(locator)}",
            };
        }
        if (matches.Count > 1)
        {
            return new ResolveResponse
            {
                Count = matches.Count,
                Error = $"定位器不唯一：{DescribeLocator(locator)}（匹配 {matches.Count} 个）",
            };
        }
        var target = matches[0];
        var visible = SafeVisible(target);
        var enabled = SafeEnabled(target);
        var actionable = IsActionable(target, action, visible, enabled);
        var password = SafeIsPassword(target);
        var summary = new ElementSummary
        {
            Role = NormalizeRole(SafeControlType(target)),
            Name = SafeName(target),
            AutomationId = SafeAutomationId(target),
            Value = password ? "***" : SafeValue(target),
            Enabled = enabled,
            Visible = visible,
        };
        string? error = null;
        if (!visible)
        {
            error = $"元素不可见：{DescribeLocator(locator)}";
        }
        else if (!actionable)
        {
            error = $"元素不可操作：{DescribeLocator(locator)}";
        }
        return new ResolveResponse
        {
            Count = 1,
            Unique = true,
            Visible = visible,
            Enabled = enabled,
            Actionable = actionable,
            Error = error,
            Element = summary,
        };
    }

    public ActionResponse PerformAction(ActionRequest request)
    {
        var resolved = Resolve(request.Locator, request.Action);
        var verification = new Verification
        {
            Unique = resolved.Unique,
            Visible = resolved.Visible,
            Actionable = resolved.Actionable,
            ActionSucceeded = false,
        };
        if (!resolved.Unique || !resolved.Visible || !resolved.Actionable)
        {
            return new ActionResponse
            {
                Ok = false,
                Error = resolved.Error ?? "元素不可操作",
                Verification = verification,
            };
        }
        var target = FindMatches(request.Locator)[0];
        try
        {
            var actual = ExecuteAction(target, request.Action, request.Value ?? "");
            verification.ActionSucceeded = true;
            return new ActionResponse
            {
                Ok = true,
                Actual = actual,
                Verification = verification,
            };
        }
        catch (Exception error)
        {
            return new ActionResponse
            {
                Ok = false,
                Error = $"动作 {request.Action} 执行失败：{error.Message}",
                Verification = verification,
            };
        }
    }

    private string ExecuteAction(AutomationElement element, string action, string value)
    {
        switch (action)
        {
            case "click":
                try
                {
                    RequireWindow().SetForeground();
                }
                catch
                {
                    // best-effort foreground
                }
                ClickElement(element);
                return "";
            case "fill":
                FillElement(element, value);
                return "";
            case "press":
                PressKey(element, string.IsNullOrEmpty(value) ? "Enter" : value);
                return "";
            case "check":
            case "uncheck":
                SetToggle(element, action == "check");
                return "";
            case "hover":
                HoverElement(element);
                return "";
            case "waitFor":
                return "";
            case "select":
                SelectOption(element, value);
                return "";
            default:
                throw new InvalidOperationException($"不支持的动作：{action}");
        }
    }

    private static void ClickElement(AutomationElement element)
    {
        var role = NormalizeRole(SafeControlType(element));
        if (role == "button")
        {
            try
            {
                if (element.Patterns.Invoke.IsSupported)
                {
                    element.Patterns.Invoke.Pattern.Invoke();
                    return;
                }
            }
            catch
            {
                // fall back to mouse click
            }
        }
        if (role is "listitem" or "tabitem" or "menuitem" or "checkbox" or "radiobutton")
        {
            try
            {
                if (element.Patterns.SelectionItem.IsSupported)
                {
                    element.Patterns.SelectionItem.Pattern.Select();
                    return;
                }
            }
            catch
            {
                // fall back to mouse click
            }
        }
        try
        {
            element.SetForeground();
        }
        catch
        {
            // ignore
        }
        element.Click();
    }

    private static void FillElement(AutomationElement element, string value)
    {
        try
        {
            if (element.Patterns.Value.IsSupported)
            {
                element.Patterns.Value.Pattern.SetValue(value);
                return;
            }
        }
        catch
        {
            // fall back to keyboard input
        }
        element.Focus();
        Keyboard.Type(value);
    }

    private static void PressKey(AutomationElement element, string key)
    {
        element.Focus();
        var virtualKey = key.Trim().ToLowerInvariant() switch
        {
            "enter" or "return" => VirtualKeyShort.RETURN,
            "tab" => VirtualKeyShort.TAB,
            "escape" or "esc" => VirtualKeyShort.ESCAPE,
            "space" => VirtualKeyShort.SPACE,
            "down" or "arrowdown" => VirtualKeyShort.DOWN,
            "up" or "arrowup" => VirtualKeyShort.UP,
            "left" or "arrowleft" => VirtualKeyShort.LEFT,
            "right" or "arrowright" => VirtualKeyShort.RIGHT,
            "delete" => VirtualKeyShort.DELETE,
            "backspace" => VirtualKeyShort.BACK,
            _ => throw new InvalidOperationException($"不支持的按键：{key}"),
        };
        Keyboard.Press(virtualKey);
    }

    private static void SetToggle(AutomationElement element, bool desired)
    {
        try
        {
            if (element.Patterns.Toggle.IsSupported)
            {
                var state = element.Patterns.Toggle.Pattern.ToggleState.ValueOrDefault;
                var isOn = state == ToggleState.On;
                if (isOn != desired)
                {
                    element.Patterns.Toggle.Pattern.Toggle();
                }
                return;
            }
        }
        catch
        {
            // fall back
        }
        try
        {
            if (element.Patterns.SelectionItem.IsSupported)
            {
                var selected = element.Patterns.SelectionItem.Pattern.IsSelected.ValueOrDefault;
                if (selected != desired)
                {
                    if (desired) element.Patterns.SelectionItem.Pattern.Select();
                    else element.Patterns.SelectionItem.Pattern.RemoveFromSelection();
                }
                return;
            }
        }
        catch
        {
            // fall back
        }
        element.Click();
    }

    private static void HoverElement(AutomationElement element)
    {
        try
        {
            var point = element.GetClickablePoint();
            Mouse.MoveTo(point);
        }
        catch
        {
            element.Focus();
        }
    }

    private static void SelectOption(AutomationElement element, string value)
    {
        try
        {
            if (element.Patterns.Value.IsSupported)
            {
                element.Patterns.Value.Pattern.SetValue(value);
                return;
            }
        }
        catch
        {
            // fall through
        }
        try
        {
            if (element.Patterns.ExpandCollapse.IsSupported)
            {
                element.Patterns.ExpandCollapse.Pattern.Expand();
            }
            var child = element.FindAllChildren()
                .FirstOrDefault(item => NormalizeText(SafeName(item)) == NormalizeText(value));
            if (child is not null && child.Patterns.SelectionItem.IsSupported)
            {
                child.Patterns.SelectionItem.Pattern.Select();
                return;
            }
        }
        catch
        {
            // fall through
        }
        throw new InvalidOperationException("无法选择该选项");
    }

    public AssertResponse Assert(AssertRequest request)
    {
        var action = request.Action;
        if (action == "assertWindow")
        {
            RefreshWindows();
            var result = EvaluateAssertion(
                RequireWindow(),
                action,
                request.Expected ?? "",
                request.Match ?? "contains");
            return new AssertResponse
            {
                Ok = result.Ok,
                Resolved = true,
                Stage = result.Ok ? "ok" : "assert",
                Actual = result.Actual,
                Error = result.Error,
                Verification = new Verification
                {
                    Unique = true,
                    Visible = true,
                    Actionable = true,
                    ActionSucceeded = true,
                },
            };
        }
        if (action == "assertHidden")
        {
            var matches = FindMatches(request.Locator);
            var visibleCount = matches.Count(SafeVisible);
            var ok = matches.Count == 0 || visibleCount == 0;
            return new AssertResponse
            {
                Ok = ok,
                Resolved = true,
                Stage = ok ? "ok" : "assert",
                Actual = matches.Count == 0 ? "not_found" : ok ? "hidden" : "visible",
                Error = ok ? null : "元素仍然可见",
                Verification = new Verification
                {
                    Unique = true,
                    Visible = !ok,
                    Actionable = true,
                    ActionSucceeded = true,
                },
            };
        }
        var resolved = Resolve(request.Locator, action);
        var verification = new Verification
        {
            Unique = resolved.Unique,
            Visible = resolved.Visible,
            Actionable = resolved.Actionable,
            ActionSucceeded = false,
        };
        if (!resolved.Unique || !resolved.Visible)
        {
            return new AssertResponse
            {
                Ok = false,
                Resolved = false,
                Stage = "resolve",
                Error = resolved.Error ?? "未找到元素",
                Verification = verification,
            };
        }
        var target = FindMatches(request.Locator)[0];
        var evaluated = EvaluateAssertion(
            target,
            action,
            request.Expected ?? "",
            request.Match ?? "exact");
        verification.ActionSucceeded = true;
        return new AssertResponse
        {
            Ok = evaluated.Ok,
            Resolved = true,
            Stage = evaluated.Ok ? "ok" : "assert",
            Actual = evaluated.Actual,
            Error = evaluated.Error,
            Verification = verification,
        };
    }

    private (bool Ok, string Actual, string? Error) EvaluateAssertion(
        AutomationElement element,
        string action,
        string expected,
        string match)
    {
        var exact = match != "contains";
        switch (action)
        {
            case "assertVisible":
            {
                var visible = SafeVisible(element);
                return (visible, visible ? "visible" : "hidden", visible ? null : "元素不可见");
            }
            case "assertEnabled":
            {
                var enabled = SafeEnabled(element);
                return (enabled, enabled ? "enabled" : "disabled", enabled ? null : "元素不可用");
            }
            case "assertText":
            {
                var actual = SafeName(element);
                if (string.IsNullOrEmpty(actual)) actual = SafeValue(element);
                var ok = TextMatches(actual, expected, exact);
                return (ok, actual, ok ? null : $"期望 \"{expected}\"，实际 \"{actual}\"");
            }
            case "assertValue":
            {
                var actual = SafeValue(element);
                var ok = TextMatches(actual, expected, exact);
                return (ok, actual, ok ? null : $"期望 \"{expected}\"，实际 \"{actual}\"");
            }
            case "assertWindow":
            {
                var actual = WindowTitle;
                var ok = TextMatches(actual, expected, exact);
                return (ok, actual, ok ? null : $"期望 \"{expected}\"，实际 \"{actual}\"");
            }
            default:
                return (false, "", $"不支持的断言：{action}");
        }
    }

    // ---------- Snapshot / Screenshot ----------

    public SnapshotResponse Snapshot()
    {
        RefreshWindows();
        var window = RequireWindow();
        var count = 0;
        var root = BuildTreeNode(window, 0, ref count);
        return new SnapshotResponse
        {
            WindowTitle = WindowTitle,
            Windows = Windows,
            Nodes = new List<TreeNode> { root },
        };
    }

    private TreeNode BuildTreeNode(AutomationElement element, int depth, ref int count)
    {
        count += 1;
        var role = SafeControlType(element);
        var password = SafeIsPassword(element);
        var node = new TreeNode
        {
            ControlType = role,
            Name = Truncate(SafeName(element), 200),
            AutomationId = Truncate(SafeAutomationId(element), 200),
            IsPassword = password ? true : null,
            Enabled = SafeEnabled(element),
            Visible = SafeVisible(element),
            Focused = SafeHasFocus(element) ? true : null,
        };
        if (!password && NormalizeRole(role) is "edit" or "combobox" or "document" or "spinner")
        {
            var value = SafeValue(element);
            if (!string.IsNullOrEmpty(value)) node.Value = Truncate(value, 200);
        }
        try
        {
            if (element.Patterns.Toggle.IsSupported)
            {
                var state = element.Patterns.Toggle.Pattern.ToggleState.ValueOrDefault;
                if (state == ToggleState.On) node.Checked = true;
            }
        }
        catch
        {
            // ignore
        }
        try
        {
            if (element.Patterns.SelectionItem.IsSupported
                && element.Patterns.SelectionItem.Pattern.IsSelected.ValueOrDefault)
            {
                node.Selected = true;
            }
        }
        catch
        {
            // ignore
        }
        try
        {
            var rect = element.BoundingRectangle;
            if (rect.Width > 0 && rect.Height > 0)
            {
                node.Bounds = new BoundsInfo
                {
                    X = rect.X,
                    Y = rect.Y,
                    Width = rect.Width,
                    Height = rect.Height,
                };
            }
        }
        catch
        {
            // ignore
        }
        if (depth < MaxSnapshotDepth && count < MaxSnapshotNodes)
        {
            try
            {
                var children = new List<TreeNode>();
                foreach (var child in element.FindAllChildren())
                {
                    if (count >= MaxSnapshotNodes) break;
                    try
                    {
                        children.Add(BuildTreeNode(child, depth + 1, ref count));
                    }
                    catch
                    {
                        // skip inaccessible child
                    }
                }
                if (children.Count > 0) node.Children = children;
            }
            catch
            {
                // ignore
            }
        }
        return node;
    }

    private static string Truncate(string value, int max)
    {
        if (string.IsNullOrEmpty(value)) return "";
        return value.Length <= max ? value : value[..max];
    }

    public byte[] CaptureScreenshot()
    {
        RefreshWindows();
        var bounds = Rectangle.Empty;
        try
        {
            if (_currentWindow is not null)
            {
                bounds = _currentWindow.BoundingRectangle;
            }
        }
        catch
        {
            bounds = Rectangle.Empty;
        }
        if (bounds.Width <= 0 || bounds.Height <= 0)
        {
            bounds = System.Windows.Forms.Screen.PrimaryScreen?.Bounds ?? new Rectangle(0, 0, 800, 600);
        }
        using var bitmap = new Bitmap(Math.Max(1, bounds.Width), Math.Max(1, bounds.Height));
        using (var graphics = Graphics.FromImage(bitmap))
        {
            graphics.CopyFromScreen(bounds.Left, bounds.Top, 0, 0, bitmap.Size);
        }
        using var stream = new MemoryStream();
        bitmap.Save(stream, ImageFormat.Png);
        return stream.ToArray();
    }

    public WindowResponse GetWindowResponse()
    {
        RefreshWindows();
        return new WindowResponse
        {
            WindowTitle = WindowTitle,
            Windows = Windows,
        };
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        try
        {
            _automation.Dispose();
        }
        catch
        {
            // ignore
        }
        try
        {
            if (!Process.HasExited)
            {
                Process.Kill(entireProcessTree: true);
                Process.WaitForExit(3000);
            }
        }
        catch
        {
            // ignore
        }
        try
        {
            Process.Dispose();
        }
        catch
        {
            // ignore
        }
    }
}
