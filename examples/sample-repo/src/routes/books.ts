// Second sample route module for repository analysis fixtures.

export interface Book {
  id: string;
  title: string;
  author: string;
  price: number;
}

const books: Book[] = [{ id: '1', title: 'TestMind Handbook', author: 'TestMind', price: 0 }];

export const bookRoutes = [
  { method: 'GET', path: '/books', handler: () => books },
  {
    method: 'POST',
    path: '/books',
    handler: (body: { title?: string; author?: string; price?: number }) => {
      if (!body.title || !body.author || typeof body.price !== 'number') {
        return { status: 400, body: { error: 'title, author and price are required' } };
      }
      const book: Book = {
        id: String(books.length + 1),
        title: body.title,
        author: body.author,
        price: body.price,
      };
      books.push(book);
      return { status: 201, body: book };
    },
  },
  {
    method: 'GET',
    path: '/books/:id',
    handler: (params: { id: string }) => {
      const book = books.find((item) => item.id === params.id);
      return book ? { status: 200, body: book } : { status: 404, body: { error: 'not found' } };
    },
  },
];
