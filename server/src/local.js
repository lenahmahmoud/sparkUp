import app from './index.js';
import { env } from './config/env.js';
import { connectDB } from './config/db.js';

async function startServer() {
  try {
    await connectDB();
    console.log('Database connected successfully');
  } catch (error) {
    console.error('Database connection failed');
    console.error(`Reason: ${error?.name ?? 'Error'}`);
    console.error(
      'Check MONGODB_URI, Atlas network access, database user, and index creation.'
    );
    process.exit(1);
  }

  app.listen(env.PORT, () => console.log(`API on ${env.PORT}`));
}

startServer();
