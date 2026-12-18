import express from 'express';
import { graphql } from 'graphql';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { schema, root } from './schema.js';

export const app = express();
app.use(express.json({ limit: '100kb' }));

// Единственный data API: все запросы и мутации идут через /graphql.
app.post('/graphql', async (req, res) => {
  const { query, variables, operationName } = req.body ?? {};
  if (typeof query !== 'string') {
    return res.status(400).json({ errors: [{ message: 'Укажите GraphQL query' }] });
  }
  const result = await graphql({
    schema, source: query, rootValue: root, variableValues: variables, operationName
  });
  res.json(result);
});

// Express отдаёт лишь файлы интерфейса; данные браузер получает через GraphQL.
app.use(express.static(fileURLToPath(new URL('./public', import.meta.url))));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 8080);
  app.listen(port, () => console.log(`http://localhost:${port}`));
}
