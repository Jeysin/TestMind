using System.Drawing;
using System.Windows.Forms;

namespace SampleWindowsApp;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        var variant = Environment.GetEnvironmentVariable("TESTMIND_VARIANT") ?? "normal";
        var variantArg = args.FirstOrDefault(a => a.StartsWith("--variant=", StringComparison.OrdinalIgnoreCase));
        if (variantArg is not null)
        {
            variant = variantArg["--variant=".Length..];
        }
        Application.Run(new MainForm(variant));
    }
}

internal sealed class MainForm : Form
{
    private readonly string _variant;
    private readonly List<TodoItem> _todos = new();
    private int _nextTodoId = 1;

    public MainForm(string variant)
    {
        _variant = variant;
        Text = "TestMind 示例桌面应用";
        Width = 640;
        Height = 520;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(245, 247, 251);
        BuildLoginView();
    }

    private bool IsRenamed => _variant is "renamed" or "hierarchy_changed";

    private void Clear()
    {
        foreach (Control control in Controls.Cast<Control>().ToArray())
        {
            Controls.Remove(control);
            control.Dispose();
        }
    }

    private static Label CreateLabel(string text, string name, string? accessibleName = null, float fontSize = 10f, bool bold = false)
    {
        return new Label
        {
            Text = text,
            Name = name,
            AccessibleName = accessibleName ?? text,
            AutoSize = true,
            Font = new Font("Segoe UI", fontSize, bold ? FontStyle.Bold : FontStyle.Regular),
            Margin = new Padding(0, 8, 0, 4),
        };
    }

    private static TextBox CreateTextBox(string name, string accessibleName, bool password = false)
    {
        return new TextBox
        {
            Name = name,
            AccessibleName = accessibleName,
            UseSystemPasswordChar = password,
            Width = 360,
            Margin = new Padding(0, 0, 0, 8),
        };
    }

    private static Button CreateButton(string text, string name, string? accessibleName = null)
    {
        return new Button
        {
            Text = text,
            Name = name,
            AccessibleName = accessibleName ?? text,
            Width = 140,
            Height = 34,
            Margin = new Padding(0, 6, 8, 6),
        };
    }

    private void BuildLoginView()
    {
        Clear();
        Text = "TestMind 示例桌面应用";
        var root = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            ColumnCount = 1,
            Padding = new Padding(36),
            AutoScroll = true,
        };
        root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        Controls.Add(root);

        root.Controls.Add(CreateLabel("登录", "loginTitle", "登录", 18f, true));

        var emailLabelText = IsRenamed ? "电子邮箱" : "邮箱";
        var passwordLabelText = IsRenamed ? "登录密码" : "密码";
        var emailLabel = CreateLabel(emailLabelText, "emailLabel");
        var emailInput = CreateTextBox("emailInput", emailLabelText);
        var passwordLabel = CreateLabel(passwordLabelText, "passwordLabel");
        var passwordInput = CreateTextBox("passwordInput", passwordLabelText, password: true);
        var statusLabel = CreateLabel("状态：未登录", "statusText");
        statusLabel.ForeColor = Color.FromArgb(107, 114, 128);

        Control loginControl;
        if (_variant == "ai")
        {
            var link = new LinkLabel
            {
                Text = "进入系统",
                Name = "loginButton",
                AccessibleName = "进入系统",
                AutoSize = true,
                Font = new Font("Segoe UI", 11f),
                Margin = new Padding(0, 10, 0, 6),
            };
            link.Click += (_, _) => AttemptLogin(emailInput, passwordInput, statusLabel);
            loginControl = link;
        }
        else
        {
            var button = CreateButton(IsRenamed ? "登录系统" : "登录", "loginButton");
            button.Click += (_, _) => AttemptLogin(emailInput, passwordInput, statusLabel);
            loginControl = button;
        }

        if (_variant == "hierarchy_changed")
        {
            var actionsGroup = new Panel
            {
                Name = "loginActionsGroup",
                AccessibleName = "登录操作",
                AutoSize = true,
                Margin = new Padding(0),
            };
            actionsGroup.Controls.Add(loginControl);
            var formGroup = new Panel
            {
                Name = "loginFormGroup",
                AccessibleName = "登录表单",
                AutoSize = true,
                Margin = new Padding(0),
            };
            formGroup.Controls.Add(emailLabel);
            formGroup.Controls.Add(emailInput);
            formGroup.Controls.Add(passwordLabel);
            formGroup.Controls.Add(passwordInput);
            formGroup.Controls.Add(actionsGroup);
            root.Controls.Add(formGroup);
        }
        else
        {
            root.Controls.Add(emailLabel);
            root.Controls.Add(emailInput);
            root.Controls.Add(passwordLabel);
            root.Controls.Add(passwordInput);
            root.Controls.Add(loginControl);
        }
        root.Controls.Add(statusLabel);
    }

    private void AttemptLogin(TextBox emailInput, TextBox passwordInput, Label statusLabel)
    {
        if (string.IsNullOrWhiteSpace(emailInput.Text) || string.IsNullOrWhiteSpace(passwordInput.Text))
        {
            statusLabel.Text = "状态：请填写邮箱和密码";
            statusLabel.AccessibleName = statusLabel.Text;
            return;
        }
        BuildTodosView();
    }

    private void BuildTodosView()
    {
        Clear();
        Text = "TestMind 示例桌面应用";
        var root = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            ColumnCount = 1,
            Padding = new Padding(28),
            AutoScroll = true,
        };
        root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        Controls.Add(root);

        var heading = _variant == "assert_changed" ? "待办事项列表" : "待办事项";
        root.Controls.Add(CreateLabel(heading, "headingText", heading, 16f, true));

        var inputRow = new FlowLayoutPanel
        {
            AutoSize = true,
            FlowDirection = FlowDirection.LeftToRight,
            Margin = new Padding(0, 6, 0, 10),
            Name = "newTodoRow",
        };
        var newTodoInput = CreateTextBox("newTodoInput", "添加待办");
        newTodoInput.Width = 300;
        var addButton = CreateButton("添加", "addTodoButton");
        addButton.Click += (_, _) => AddTodo(newTodoInput.Text);
        inputRow.Controls.Add(newTodoInput);
        inputRow.Controls.Add(addButton);
        root.Controls.Add(inputRow);

        var todoList = new FlowLayoutPanel
        {
            Name = "todoList",
            AccessibleName = "待办列表",
            Dock = DockStyle.Top,
            AutoSize = true,
            FlowDirection = FlowDirection.TopDown,
            WrapContents = false,
            Margin = new Padding(0),
        };
        foreach (var todo in _todos.ToArray())
        {
            todoList.Controls.Add(BuildTodoRow(todo));
        }
        root.Controls.Add(todoList);

        var openDetail = CreateButton("打开详情", "openDetailButton");
        openDetail.Click += (_, _) => OpenDetailWindow();
        root.Controls.Add(openDetail);
    }

    private Panel BuildTodoRow(TodoItem todo)
    {
        var row = new Panel
        {
            Name = $"todoItem-{todo.Id}",
            AccessibleName = todo.Title,
            Width = 560,
            Height = 44,
            Margin = new Padding(0, 2, 0, 2),
        };
        var title = CreateLabel(todo.Title, $"todoTitle-{todo.Id}", todo.Title, 10f);
        title.Location = new Point(0, 10);
        title.Width = 220;
        title.AutoSize = false;
        row.Controls.Add(title);

        var status = CreateLabel(todo.Done ? "已完成" : "进行中", $"todoStatus-{todo.Id}", todo.Done ? "已完成" : "进行中", 9f);
        status.Location = new Point(228, 12);
        status.Width = 80;
        status.AutoSize = false;
        row.Controls.Add(status);

        var doneButton = CreateButton("完成", $"done-{todo.Id}", $"完成 {todo.Title}");
        doneButton.Width = 90;
        doneButton.Height = 30;
        doneButton.Location = new Point(316, 6);
        doneButton.Enabled = !todo.Done;
        doneButton.Click += (_, _) =>
        {
            todo.Done = true;
            BuildTodosView();
        };
        row.Controls.Add(doneButton);

        var deleteButton = CreateButton("删除", $"delete-{todo.Id}", $"删除 {todo.Title}");
        deleteButton.Width = 90;
        deleteButton.Height = 30;
        deleteButton.Location = new Point(414, 6);
        deleteButton.Click += (_, _) =>
        {
            _todos.Remove(todo);
            BuildTodosView();
        };
        row.Controls.Add(deleteButton);
        return row;
    }

    private void AddTodo(string text)
    {
        var title = text.Trim();
        if (title.Length == 0) return;
        _todos.Add(new TodoItem(_nextTodoId++, title, false));
        BuildTodosView();
    }

    private void OpenDetailWindow()
    {
        var detail = new Form
        {
            Text = "待办详情",
            Width = 420,
            Height = 280,
            StartPosition = FormStartPosition.CenterParent,
            BackColor = Color.White,
        };
        var heading = CreateLabel("待办详情", "detailHeading", "待办详情", 15f, true);
        heading.Location = new Point(28, 24);
        detail.Controls.Add(heading);
        var status = CreateLabel("待办数据已同步", "detailStatus", "待办数据已同步", 10f);
        status.Location = new Point(28, 72);
        detail.Controls.Add(status);
        var close = CreateButton("关闭窗口", "closeDetailButton");
        close.Location = new Point(28, 120);
        close.Click += (_, _) => detail.Close();
        detail.Controls.Add(close);
        detail.Show();
    }

    private sealed class TodoItem
    {
        public TodoItem(int id, string title, bool done)
        {
            Id = id;
            Title = title;
            Done = done;
        }

        public int Id { get; }
        public string Title { get; }
        public bool Done { get; set; }
    }
}
