import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const VARIANTS = new Set(['normal', 'renamed', 'ai', 'assert_changed']);

function normalizeVariant(value) {
  return VARIANTS.has(value) ? value : 'normal';
}

function renderHtml(variant) {
  const page = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>TestMind 示例待办应用</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #f5f7fb; margin: 0; color: #1f2329; }
  main { max-width: 520px; margin: 48px auto; background: #fff; border-radius: 12px; padding: 28px 32px; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08); }
  h1 { margin: 0 0 20px; font-size: 24px; }
  label { display: block; margin: 14px 0 6px; font-size: 14px; color: #4b5563; }
  input { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid #d0d5dd; border-radius: 8px; font-size: 14px; }
  button, a.button { display: inline-block; margin-top: 16px; padding: 10px 18px; border: 0; border-radius: 8px; background: #1677ff; color: #fff; font-size: 14px; cursor: pointer; text-decoration: none; }
  button.secondary { background: #fff; color: #1677ff; border: 1px solid #1677ff; margin-top: 0; padding: 4px 10px; font-size: 12px; }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  .row { display: flex; gap: 8px; align-items: center; }
  .row input { flex: 1; }
  .row button { margin-top: 0; }
  ul { list-style: none; padding: 0; margin: 20px 0 0; }
  li { display: flex; align-items: center; gap: 8px; padding: 10px 0; border-bottom: 1px solid #f0f2f5; }
  .todo-title { flex: 1; }
  .todo-status { font-size: 12px; color: #16a34a; }
</style>
</head>
<body>
<div id="app"></div>
<script>
window.__VARIANT__ = ${JSON.stringify(variant)};
(function () {
  var app = document.getElementById('app');
  function getTodos() {
    try { return JSON.parse(localStorage.getItem('tm_todos') || '[]'); } catch (e) { return []; }
  }
  function setTodos(todos) { localStorage.setItem('tm_todos', JSON.stringify(todos)); }
  function isAuthed() { return sessionStorage.getItem('tm_auth') === '1'; }
  function loginPage() {
    var v = window.__VARIANT__;
    var emailLabel = v === 'renamed' ? '电子邮箱' : '邮箱';
    var passwordLabel = v === 'renamed' ? '登录密码' : '密码';
    var submitHtml = v === 'ai'
      ? '<a href="#" role="link" id="login-link" class="button">进入系统</a>'
      : '<button type="submit">' + (v === 'renamed' ? '登录系统' : '登录') + '</button>';
    app.innerHTML =
      '<main>' +
      '<h1>登录</h1>' +
      '<form id="login-form">' +
      '<label for="email">' + emailLabel + '</label>' +
      '<input id="email" name="email" type="email" autocomplete="off" />' +
      '<label for="password">' + passwordLabel + '</label>' +
      '<input id="password" name="password" type="password" autocomplete="off" />' +
      submitHtml +
      '</form>' +
      '</main>';
    function goTodos(event) {
      if (event) event.preventDefault();
      sessionStorage.setItem('tm_auth', '1');
      history.pushState({}, '', '/todos');
      render();
    }
    var form = document.getElementById('login-form');
    form.addEventListener('submit', goTodos);
    var link = document.getElementById('login-link');
    if (link) link.addEventListener('click', goTodos);
  }
  function todosPage() {
    if (!isAuthed()) {
      history.replaceState({}, '', '/login');
      loginPage();
      return;
    }
    var heading = window.__VARIANT__ === 'assert_changed' ? '待办事项列表' : '待办事项';
    app.innerHTML =
      '<main>' +
      '<h1>' + heading + '</h1>' +
      '<div class="row">' +
      '<input id="new-todo" placeholder="添加待办" />' +
      '<button id="add-todo" type="button">添加</button>' +
      '</div>' +
      '<ul id="todo-list"></ul>' +
      '</main>';
    var list = document.getElementById('todo-list');
    function renderList() {
      var todos = getTodos();
      list.innerHTML = '';
      todos.forEach(function (todo) {
        var li = document.createElement('li');
        var title = document.createElement('span');
        title.className = 'todo-title';
        title.textContent = todo.title;
        var status = document.createElement('span');
        status.className = 'todo-status';
        status.textContent = todo.done ? '已完成' : '进行中';
        var done = document.createElement('button');
        done.type = 'button';
        done.className = 'secondary';
        done.setAttribute('aria-label', '完成 ' + todo.title);
        done.textContent = '完成';
        done.disabled = Boolean(todo.done);
        done.addEventListener('click', function () {
          var next = getTodos().map(function (item) {
            return item.id === todo.id ? { id: item.id, title: item.title, done: true } : item;
          });
          setTodos(next);
          renderList();
        });
        var remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'secondary';
        remove.setAttribute('aria-label', '删除 ' + todo.title);
        remove.textContent = '删除';
        remove.addEventListener('click', function () {
          setTodos(getTodos().filter(function (item) { return item.id !== todo.id; }));
          renderList();
        });
        li.appendChild(title);
        li.appendChild(status);
        li.appendChild(done);
        li.appendChild(remove);
        list.appendChild(li);
      });
    }
    document.getElementById('add-todo').addEventListener('click', function () {
      var input = document.getElementById('new-todo');
      var title = (input.value || '').trim();
      if (!title) return;
      var todos = getTodos();
      todos.push({ id: String(Date.now()) + '-' + String(todos.length), title: title, done: false });
      setTodos(todos);
      input.value = '';
      renderList();
    });
    renderList();
  }
  function render() {
    var path = location.pathname;
    if (path === '/todos') {
      todosPage();
      return;
    }
    if (path !== '/login') {
      history.replaceState({}, '', '/login');
    }
    loginPage();
  }
  window.addEventListener('popstate', render);
  render();
})();
</script>
</body>
</html>`;
  return page;
}

export function startSampleWebApp(options = {}) {
  let variant = normalizeVariant(options.variant);
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/__health') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ status: 'ok', variant }));
      return;
    }
    if (url.pathname === '/__variant') {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk.toString();
        });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body || '{}');
            variant = normalizeVariant(parsed.variant);
          } catch {
            // ignore invalid body
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ variant }));
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ variant }));
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(renderHtml(variant));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        server,
        port,
        url: `http://127.0.0.1:${port}`,
        setVariant(next) {
          variant = normalizeVariant(next);
        },
        close() {
          return new Promise((done) => server.close(() => done()));
        },
      });
    });
  });
}

function parseArgs(argv) {
  const result = { port: Number(process.env.PORT ?? 4173), variant: process.env.VARIANT ?? 'normal' };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--port') result.port = Number(argv[index + 1]);
    if (argv[index] === '--variant') result.variant = argv[index + 1];
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  startSampleWebApp({ port: args.port, variant: args.variant }).then((app) => {
    console.log(`[sample-web-app] listening on ${app.url} (variant=${args.variant})`);
  });
}
