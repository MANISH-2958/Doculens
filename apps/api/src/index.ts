import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/schema.js';

const config = loadConfig();
const db = openDatabase(config.dbPath);
const app = createApp(db, config);

app.listen(config.apiPort, () => {
  console.log(
    `[DocuLens API] listening on http://localhost:${config.apiPort} (provider: ${config.llmProvider}, db: ${config.dbPath})`
  );
});
