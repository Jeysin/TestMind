// Sample route module used as a fixture for repository analysis and diff evaluation.
// It intentionally keeps dependencies minimal so it can be parsed without installing packages.

export interface Todo {
  id: string;
  title: string;
  status: 'open' | 'done';
  priority?: number;
}

const todos: Todo[] = [{ id: '1', title: 'Try TestMind', status: 'open', priority: 3 }];

export const todoRoutes = [
  { method: 'GET', path: '/todos', handler: () => todos },
  {
    method: 'POST',
    path: '/todos',
    handler: (body: { title?: string; priority?: number }) => {
      if (!body.title) {
        return { status: 400, body: { error: 'title is required' } };
      }
      const todo: Todo = {
        id: String(todos.length + 1),
        title: body.title,
        status: 'open',
        priority: body.priority,
      };
      todos.push(todo);
      return { status: 201, body: todo };
    },
  },
  {
    method: 'GET',
    path: '/todos/:id',
    handler: (params: { id: string }) => {
      const todo = todos.find((item) => item.id === params.id);
      return todo ? { status: 200, body: todo } : { status: 404, body: { error: 'not found' } };
    },
  },
];
